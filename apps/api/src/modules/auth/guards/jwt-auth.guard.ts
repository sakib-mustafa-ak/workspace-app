import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AuthException, AuthErrorCode } from '../errors/auth.errors';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ALLOW_UNVERIFIED_KEY } from '../decorators/allow-unverified.decorator';
import { TokenService } from '../services/token.service';
import { SessionRepository } from '../repositories/session.repository';
import { UserRepository } from '../repositories/user.repository';
import type { CurrentUser } from '../interfaces/current-user.interface';
import type { AccessTokenPayload } from '../interfaces/jwt-payload.interface';

const BEARER_RE = /^Bearer\s+(.+)$/;

/**
 * Bearer-token guard.
 *
 * Behavior:
 *  - Endpoints marked `@Public()` are skipped entirely.
 *  - Other endpoints REQUIRE `Authorization: Bearer <token>` and that
 *    the token must verify against the configured ACCESS secret.
 *  - On success: populate `request.user` so controllers can read it.
 *  - On failure: throw an `AuthException` with a stable code so the
 *    global filter translates it cleanly.
 *
 * Why a guard rather than middleware? Because decorators are the unit
 * of opt-out: `Public()` rides alongside endpoints. Middleware runs
 * per-route-group and would leak per-handler state we don't want.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  private readonly logger = new Logger(JwtAuthGuard.name);

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TokenService) private readonly tokenService: TokenService,
    @Inject(UserRepository) private readonly userRepository: UserRepository,
    @Inject(SessionRepository)
    private readonly sessionRepository: SessionRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string> }>();
    const header = request.headers['authorization'] ?? '';
    const match = BEARER_RE.exec(header);
    if (!match) {
      throw new AuthException(
        AuthErrorCode.UNAUTHENTICATED,
        'Authentication required.',
      );
    }

    let verified: AccessTokenPayload;
    try {
      verified = await this.tokenService.verifyAccessToken(match[1]);
    } catch (err) {
      // Verification failures are auth issues, never engineering bugs.
      this.logger.warn(
        { reason: (err as Error).message },
        'Access token verification failed',
      );
      throw new AuthException(
        AuthErrorCode.UNAUTHENTICATED,
        'Invalid or expired token.',
      );
    }

    const sid =
      typeof verified.sid === 'string' && verified.sid.length > 0
        ? verified.sid
        : null;
    const impersonatorId =
      typeof verified.impersonatorId === 'string' &&
      verified.impersonatorId.length > 0
        ? verified.impersonatorId
        : null;

    if ((!sid && !impersonatorId) || (sid && impersonatorId)) {
      throw new AuthException(
        AuthErrorCode.UNAUTHENTICATED,
        'Authentication required.',
      );
    }

    const user = await this.userRepository.findByIdWithPassword(verified.sub);
    if (!user || user.deletedAt !== null || user.status === 'DELETED') {
      throw new AuthException(
        AuthErrorCode.UNAUTHENTICATED,
        'Authenticated user no longer exists.',
      );
    }

    // Suspension must be enforced at the guard, not just at login — a
    // suspended user's access token would otherwise keep working for the
    // rest of its TTL.
    if (user.status === 'SUSPENDED') {
      throw new AuthException(
        AuthErrorCode.UNAUTHENTICATED,
        'Account is suspended.',
      );
    }

    if (sid) {
      const session = await this.sessionRepository.findById(sid);
      if (
        !session ||
        session.userId !== user.id ||
        session.revokedAt !== null ||
        session.expiresAt.getTime() <= Date.now()
      ) {
        throw new AuthException(
          AuthErrorCode.UNAUTHENTICATED,
          'Session is invalid or has expired.',
        );
      }
    } else if (impersonatorId) {
      const impersonator =
        await this.userRepository.findByIdWithPassword(impersonatorId);
      if (
        !impersonator ||
        impersonator.deletedAt !== null ||
        impersonator.status !== 'ACTIVE' ||
        !impersonator.isAdmin ||
        impersonator.id === user.id
      ) {
        throw new AuthException(
          AuthErrorCode.UNAUTHENTICATED,
          'Impersonation session is no longer valid.',
        );
      }
    }

    const allowUnverified = this.reflector.getAllAndOverride<boolean>(
      ALLOW_UNVERIFIED_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!user.emailVerifiedAt && !allowUnverified) {
      throw new AuthException(
        AuthErrorCode.EMAIL_NOT_VERIFIED,
        'Verify your email before accessing your workspace.',
      );
    }

    const current: CurrentUser = {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      status: user.status,
      emailVerifiedAt: user.emailVerifiedAt,
      isAdmin: user.isAdmin,
      sessionId: sid,
      impersonatorId,
    };

    (request as unknown as { user: CurrentUser }).user = current;

    return true;
  }
}
