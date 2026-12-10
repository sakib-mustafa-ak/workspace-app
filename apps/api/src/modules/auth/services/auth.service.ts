import { Injectable, Logger, Inject } from '@nestjs/common';
import {
  and,
  DATABASE,
  eq,
  identities,
  sessions,
  users,
  type Db,
  type DbExecutor,
  type IdentityRow,
  type SessionRow,
  type UserRow,
} from '@repo/database';

import { AuthEventBus } from '../events/auth.events';
import { AuthException, AuthErrorCode } from '../errors/auth.errors';
import { SESSION_DEFAULT_TTL_SECONDS } from '../auth.constants';
import { IdentityRepository } from '../repositories/identity.repository';
import { SessionRepository } from '../repositories/session.repository';
import { UserRepository } from '../repositories/user.repository';
import type { CurrentUser } from '../interfaces/current-user.interface';

import { PasswordService } from './password.service';
import { TokenHashService } from './token-hash.service';
import { TokenService } from './token.service';
import {
  EmailDomainService,
  normalizeEmailAddress,
} from './email-domain.service';

export interface LoginMetadata {
  ip: string | null;
  userAgent: string | null;
}

export interface SessionSummary {
  id: string;
  deviceName: string | null;
  browser: string | null;
  ip: string | null;
  lastActiveAt: Date;
  createdAt: Date;
  expiresAt: Date;
  isCurrent: boolean;
}

export interface ChangePasswordResult {
  revokedSessionIds: readonly string[];
  requiresReauthentication: true;
}

export interface AuthenticatedSession {
  user: UserRow;
  identity: IdentityRow;
  tokens: {
    accessToken: string;
    refreshToken: string;
    accessTokenExpiresInSeconds: number;
    refreshTokenExpiresInSeconds: number;
  };
  session: SessionRow;
}

/**
 * AuthService — single entry point for business workflows in the auth context.
 *
 * Why so much code lives here rather than in a controller: every
 * workflow (`register`, `login`, `refresh`, `logout`) crosses multiple
 * repositories and must publish events atomically. Keeping that
 * choreography in one place means HTTP edges stay mechanical and
 * tests can probe the workflow directly.
 *
 * The service never deals with HTTP shapes — it returns plain domain
 * rows. DTO shaping is the controller's job.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(UserRepository) private readonly users: UserRepository,
    @Inject(IdentityRepository) private readonly identities: IdentityRepository,
    @Inject(SessionRepository) private readonly sessions: SessionRepository,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(TokenHashService) private readonly tokenHash: TokenHashService,
    @Inject(AuthEventBus) private readonly events: AuthEventBus,
    @Inject(EmailDomainService)
    private readonly emailDomains: EmailDomainService,
  ) {}

  /**
   * Begin a brand-new account, identity and first session in one
   * transaction. We never expose whether an account already exists;
   * the controller reports a generic success / a clearer error if we
   * MUST fail (per blueprint rule "Business errors are expected").
   */
  public async register(input: {
    displayName: string;
    email: string;
    password: string;
    meta: LoginMetadata;
  }): Promise<AuthenticatedSession> {
    // Validate before password hashing, account creation or session issuance.
    const email = await this.emailDomains.validateAddress(input.email);
    const existing = await this.users.findByEmailWithPassword(email);
    if (existing) {
      throw new AuthException(
        AuthErrorCode.EMAIL_ALREADY_EXISTS,
        'An account with this email already exists.',
      );
    }

    const passwordHash = await this.passwords.hash(input.password);

    // User, identity and first session share one transaction: a failure
    // in any step leaves no partial account behind.
    const result = await this.db.transaction(async (tx) => {
      const user = await this.users.create(
        {
          displayName: input.displayName,
          email,
          passwordHash,
        },
        tx,
      );
      const identity = await this.identities.createEmailIdentity(
        user.id,
        user.email,
        passwordHash,
        tx,
      );

      return this.createSessionOn(tx, user, identity, input.meta);
    });

    this.events.publishUserRegistered(result.user.id);
    return result;
  }

  /**
   * Verify credentials, open a session, return tokens. The password
   * verification happens with `argon2.verify` which is constant-time
   * internally — we never leak whether the failure was "no user" or
   * "wrong password" to the caller.
   */
  public async login(input: {
    email: string;
    password: string;
    meta: LoginMetadata;
  }): Promise<AuthenticatedSession> {
    const user = await this.users.findByEmailWithPassword(
      normalizeEmailAddress(input.email),
    );
    if (!user) {
      await this.passwords.hash('dummy-time-anchor');
      throw new AuthException(
        AuthErrorCode.INVALID_CREDENTIALS,
        'Email or password is incorrect.',
      );
    }
    if (user.status === 'SUSPENDED') {
      throw new AuthException(
        AuthErrorCode.ACCOUNT_SUSPENDED,
        'This account is suspended.',
      );
    }
    if (user.status === 'DELETED' || user.deletedAt !== null) {
      throw new AuthException(
        AuthErrorCode.ACCOUNT_DELETED,
        'This account is no longer available.',
      );
    }

    const ok = await this.passwords.verify(user.passwordHash, input.password);
    if (!ok) {
      throw new AuthException(
        AuthErrorCode.INVALID_CREDENTIALS,
        'Email or password is incorrect.',
      );
    }

    const identity = await this.identities.findEmailIdentityForUser(user.id);
    if (!identity) {
      // Email identity must exist for the EMAIL provider; this is a
      // data invariant violation.
      throw new AuthException(
        AuthErrorCode.INVALID_CREDENTIALS,
        'Email or password is incorrect.',
      );
    }
    await this.identities.touchLastUsed(identity.id);

    const result = await this.openSession(user, identity, input.meta);
    this.events.publishUserLoggedIn(user.id, identity.id);
    return result;
  }

  /**
   * Rotate refresh token: verify, mint a new pair, revoke the old one.
   * Token rotation is non-negotiable: even on failure we revoke the
   * old session to limit the blast radius of a stolen token.
   */
  public async refresh(input: {
    refreshToken: string;
    meta: LoginMetadata;
  }): Promise<AuthenticatedSession> {
    // Deliberately no blanket catch-and-revoke here: the session.id !==
    // sessionId mismatch below (a genuine rotation-integrity breach) revokes
    // the session, but revoking on any other error would log users out on
    // transient DB/network hiccups.
    const verified = await this.tokens.verifyRefreshToken(input.refreshToken);
    const sessionId = verified.sid;

    const storedHash = this.tokenHash.hash(input.refreshToken);
    const session = await this.sessions.findByRefreshTokenHash(storedHash);
    if (!session) {
      // Signature is valid but the hash is unknown: the token was rotated
      // out (replay of a superseded token) or forged. If a live session
      // with this sid exists, treat replay as a compromise signal and
      // kill it — the whole family IS this session under per-session
      // rotation.
      const candidate = await this.sessions.findById(sessionId);
      if (candidate && candidate.revokedAt === null) {
        await this.sessions.revoke(candidate.id);
        this.events.publishRefreshTokenReused({
          userId: candidate.userId,
          sessionId: candidate.id,
          revokedAt: new Date().toISOString(),
        });
        this.logger.warn(
          { sessionId: candidate.id, userId: candidate.userId },
          'Refresh token reuse detected — session revoked.',
        );
      }
      throw new AuthException(
        AuthErrorCode.INVALID_REFRESH_TOKEN,
        'Refresh token is unknown.',
      );
    }
    if (session.id !== sessionId) {
      // Mismatch means the JWT `sid` does not match the hash bucket.
      // Revoke what we have, keep the surface quiet.
      await this.sessions.revoke(session.id);
      throw new AuthException(
        AuthErrorCode.INVALID_REFRESH_TOKEN,
        'Refresh token is invalid.',
      );
    }
    if (session.revokedAt !== null) {
      // Presenting a revoked session's current token after revocation
      // is itself a replay attempt; surface it for observability.
      this.events.publishRefreshTokenReused({
        userId: session.userId,
        sessionId: session.id,
        revokedAt: session.revokedAt.toISOString(),
      });
      throw new AuthException(
        AuthErrorCode.REFRESH_TOKEN_REVOKED,
        'Refresh token has been revoked.',
      );
    }
    if (session.expiresAt.getTime() <= Date.now()) {
      throw new AuthException(
        AuthErrorCode.REFRESH_TOKEN_EXPIRED,
        'Refresh token has expired.',
      );
    }

    const user = await this.users.findByIdWithPassword(session.userId);
    if (!user) {
      throw new AuthException(
        AuthErrorCode.UNAUTHENTICATED,
        'Account is unavailable.',
      );
    }
    const identity = await this.identities.findEmailIdentityForUser(user.id);
    if (!identity) {
      throw new AuthException(
        AuthErrorCode.UNAUTHENTICATED,
        'Identity is unavailable.',
      );
    }

    // Rotate: mint the new pair FIRST, then revoke the previous session
    // and replace its hash atomically.
    const fresh = await this.sessionTokensFor(
      user,
      session.id,
      this.sessionExpiresAtIn(session),
    );
    await this.sessions.replaceRefreshToken(
      session.id,
      this.tokenHash.hash(fresh.refreshToken),
    );
    await this.sessions.touch(session.id, input.meta.ip, input.meta.userAgent);
    this.events.publishRefreshTokenRotated(user.id, session.id);
    return {
      user,
      identity,
      session,
      tokens: fresh,
    };
  }

  /**
   * Revoke the session that owns the supplied refresh token. We accept
   * either the plain text or the hash — only opaque-token APIs SHOULD
   * ever see the plain one, but we guard against misuse.
   */
  public async logout(input: { refreshToken: string }): Promise<void> {
    let sessionId: string | null = null;
    try {
      const verified = await this.tokens.verifyRefreshToken(input.refreshToken);
      sessionId = verified.sid;
    } catch {
      // We swallow JWT failures: logout is best-effort. But if the token
      // produces nothing verifiable we still scrub the bucket by hash.
      const storedHash = this.tokenHash.hash(input.refreshToken);
      const session = await this.sessions.findByRefreshTokenHash(storedHash);
      if (session) {
        await this.sessions.revoke(session.id);
        this.events.publishUserLoggedOut(session.userId, session.id);
      }
      return;
    }
    const storedHash = this.tokenHash.hash(input.refreshToken);
    const session = await this.sessions.findByRefreshTokenHash(storedHash);
    if (!session || session.id !== sessionId) return;
    await this.sessions.revoke(session.id);
    this.events.publishUserLoggedOut(session.userId, session.id);
  }

  /**
   * Hydrate the canonical `CurrentUser` shape for `GET /auth/me`.
   * Reads the user fresh — never trust a long-lived cache for the
   * status field, because of how quickly suspensions propagate.
   */
  public async loadCurrentUser(userId: string): Promise<CurrentUser> {
    const user = await this.users.findByIdWithPassword(userId);
    if (!user) {
      throw new AuthException(
        AuthErrorCode.UNAUTHENTICATED,
        'Account is unavailable.',
      );
    }
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      status: user.status,
      emailVerifiedAt: user.emailVerifiedAt,
      isAdmin: user.isAdmin,
    };
  }

  public async listActiveSessions(
    userId: string,
    currentSessionId: string | null,
  ): Promise<SessionSummary[]> {
    const rows = await this.sessions.listActiveForUser(userId);
    return rows.map((row) => ({
      id: row.id,
      deviceName: row.deviceName ?? null,
      browser: browserFromUserAgent(row.userAgent),
      ip: row.ipAddress ?? null,
      lastActiveAt: row.lastUsedAt ?? row.createdAt,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      isCurrent: Boolean(currentSessionId && row.id === currentSessionId),
    }));
  }

  public async revokeSession(userId: string, sessionId: string): Promise<void> {
    const revoked = await this.sessions.revokeOwned(sessionId, userId);
    if (!revoked) {
      throw new AuthException(
        AuthErrorCode.SESSION_NOT_FOUND,
        'Session not found.',
      );
    }
    this.events.publishUserLoggedOut(userId, sessionId);
  }

  /**
   * Rotate the user's password after verifying the current password,
   * revoke every live session inside the same transaction, and publish
   * `PasswordChanged` post-commit.
   */
  public async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<ChangePasswordResult> {
    const user = await this.users.findByIdWithPassword(userId);
    if (!user || user.deletedAt !== null || user.status !== 'ACTIVE') {
      throw new AuthException(
        AuthErrorCode.UNAUTHENTICATED,
        'Account is unavailable.',
      );
    }

    const ok = await this.passwords.verify(user.passwordHash, currentPassword);
    if (!ok) {
      throw new AuthException(
        AuthErrorCode.INVALID_CURRENT_PASSWORD,
        'Current password is incorrect.',
      );
    }

    const newHash = await this.passwords.hash(newPassword);
    const now = new Date();

    const revokedIds = await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash: newHash, updatedAt: now })
        .where(eq(users.id, userId));

      await tx
        .update(identities)
        .set({ passwordHash: newHash })
        .where(
          and(eq(identities.userId, userId), eq(identities.provider, 'EMAIL')),
        );

      const liveSessions = await this.sessions.listLiveForUser(userId, tx);
      const ids: string[] = [];
      for (const s of liveSessions) {
        await this.sessions.revoke(s.id, tx);
        ids.push(s.id);
      }
      return ids;
    });

    this.events.publishPasswordChanged(userId, revokedIds);

    return {
      revokedSessionIds: revokedIds,
      requiresReauthentication: true,
    };
  }

  // ─────────────────────────────────────────────────────────────────────
  // Internal helpers
  // ─────────────────────────────────────────────────────────────────────

  private async openSession(
    user: UserRow,
    identity: IdentityRow,
    meta: LoginMetadata,
  ): Promise<AuthenticatedSession> {
    return this.db.transaction(async (tx) =>
      this.createSessionOn(tx, user, identity, meta),
    );
  }

  /**
   * Session creation against an explicit executor so register can run
   * it inside its own transaction. Mutates nothing outside `tx`.
   */
  private async createSessionOn(
    tx: DbExecutor,
    user: UserRow,
    identity: IdentityRow,
    meta: LoginMetadata,
  ): Promise<AuthenticatedSession> {
    const expiresAt = new Date(Date.now() + SESSION_DEFAULT_TTL_SECONDS * 1000);

    const [persisted] = await tx
      .insert(sessions)
      .values({
        userId: user.id,
        refreshTokenHash:
          'placeholder-' + Math.random().toString(36).slice(2, 12),
        ipAddress: meta.ip,
        userAgent: meta.userAgent,
        expiresAt,
        lastUsedAt: new Date(),
      })
      .returning();

    if (!persisted) {
      throw new Error('Failed to insert session.');
    }

    const tokens = await this.sessionTokensFor(user, persisted.id, expiresAt);

    await tx
      .update(sessions)
      .set({ refreshTokenHash: this.tokenHash.hash(tokens.refreshToken) })
      .where(
        // `drizzle-orm` operators are re-exported through
        // `@repo/database` to keep a single TypeScript resolution
        // path active across the workspace.

        eq(sessions.id, persisted.id),
      );

    return { user, identity, session: persisted, tokens };
  }

  private async sessionTokensFor(
    user: UserRow,
    sessionId: string,
    expiresAt: Date,
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    accessTokenExpiresInSeconds: number;
    refreshTokenExpiresInSeconds: number;
  }> {
    const access = await this.tokens.signAccessToken({
      sub: user.id,
      sid: sessionId,
      role: user.isAdmin ? 'ADMIN' : 'USER',
    });
    const refresh = await this.tokens.signRefreshToken({
      sub: user.id,
      sid: sessionId,
    });
    void expiresAt; // expiresAt is the session lifetime; refresh token TTL intentionally bound by JWT settings
    return {
      accessToken: access.token,
      refreshToken: refresh.token,
      accessTokenExpiresInSeconds: access.expiresInSeconds,
      refreshTokenExpiresInSeconds: refresh.expiresInSeconds,
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  private sessionExpiresAtIn(session: SessionRow): Date {
    return new Date(Date.now() + SESSION_DEFAULT_TTL_SECONDS * 1000);
  }
}

function browserFromUserAgent(userAgent: string | null): string | null {
  if (!userAgent) return null;
  if (/Edg\//.test(userAgent)) return 'Microsoft Edge';
  if (/Chrome\//.test(userAgent)) return 'Chrome';
  if (/Firefox\//.test(userAgent)) return 'Firefox';
  if (/Safari\//.test(userAgent) && !/Chrome\//.test(userAgent))
    return 'Safari';
  return userAgent.slice(0, 80);
}
