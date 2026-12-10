import { Test, TestingModule } from '@nestjs/testing';

import { DATABASE, type UserRow, type IdentityRow } from '@repo/database';

import { SESSION_DEFAULT_TTL_SECONDS } from '../auth.constants';
import { AuthEventBus } from '../events/auth.events';
import { IdentityRepository } from '../repositories/identity.repository';
import { SessionRepository } from '../repositories/session.repository';
import { UserRepository } from '../repositories/user.repository';
import { PasswordService } from './password.service';
import { TokenHashService } from './token-hash.service';
import { TokenService } from './token.service';
import { AuthService } from './auth.service';
import { EmailDomainService } from './email-domain.service';

const mockUser: UserRow = {
  isAdmin: false,
  id: 'u1',
  displayName: 'Test User',
  email: 'test@test.com',
  passwordHash: 'argon2$hash',
  status: 'ACTIVE',
  avatarUrl: null,
  bio: null,
  timezone: null,
  locale: null,
  emailVerifiedAt: new Date(),
  lastLoginAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
};

const mockIdentity: IdentityRow = {
  id: 'i1',
  userId: 'u1',
  provider: 'EMAIL',
  providerUserId: null,
  emailForOAuth: null,
  isPrimary: true,
  passwordHash: 'argon2$hash',
  lastUsedAt: null,
  createdAt: new Date(),
  deletedAt: null,
};

describe('AuthService session lifecycle', () => {
  let service: AuthService;
  let users: jest.Mocked<UserRepository>;
  let sessions: jest.Mocked<SessionRepository>;
  let passwords: jest.Mocked<PasswordService>;
  let events: jest.Mocked<AuthEventBus>;
  let db: { transaction: jest.Mock };
  let tx: {
    insert: jest.Mock;
    values: jest.Mock;
    returning: jest.Mock;
    update: jest.Mock;
    set: jest.Mock;
    where: jest.Mock;
  };

  const persistedSession = () => ({
    id: 's1',
    userId: 'u1',
    refreshTokenHash: 'placeholder',
    deviceName: null,
    ipAddress: null,
    userAgent: null,
    publicKeys: null,
    expiresAt: new Date(0),
    lastUsedAt: new Date(),
    revokedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  beforeEach(async () => {
    const inserted: Record<string, unknown> = {};
    tx = {
      insert: jest.fn().mockReturnThis(),
      values: jest.fn().mockImplementation((v: Record<string, unknown>) => {
        Object.assign(inserted, v);
        return tx;
      }),
      returning: jest
        .fn()
        .mockImplementation(() => [{ ...persistedSession(), ...inserted }]),
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockResolvedValue(undefined),
    };
    db = {
      transaction: jest
        .fn()
        .mockImplementation((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: EmailDomainService,
          useValue: {
            validateAddress: jest
              .fn()
              .mockImplementation((email: string) => Promise.resolve(email)),
          },
        },
        { provide: DATABASE, useValue: db },
        {
          provide: UserRepository,
          useValue: {
            findByEmailWithPassword: jest.fn().mockResolvedValue(mockUser),
            findByIdWithPassword: jest.fn().mockResolvedValue(mockUser),
          },
        },
        {
          provide: IdentityRepository,
          useValue: {
            findEmailIdentityForUser: jest.fn().mockResolvedValue(mockIdentity),
            touchLastUsed: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: SessionRepository,
          useValue: {
            findByRefreshTokenHash: jest.fn(),
            findById: jest.fn(),
            revoke: jest.fn(),
            replaceRefreshToken: jest.fn(),
            touch: jest.fn(),
            listActiveForUser: jest.fn(),
            listLiveForUser: jest.fn(),
            revokeOwned: jest.fn(),
          },
        },
        {
          provide: PasswordService,
          useValue: {
            hash: jest.fn().mockResolvedValue('argon2$hash'),
            verify: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: TokenService,
          useValue: {
            signAccessToken: jest
              .fn()
              .mockResolvedValue({ token: 'access', expiresInSeconds: 900 }),
            signRefreshToken: jest
              .fn()
              .mockResolvedValue({ token: 'refresh', expiresInSeconds: 30 }),
            verifyRefreshToken: jest.fn().mockResolvedValue({ sid: 's1' }),
          },
        },
        {
          provide: TokenHashService,
          useValue: { hash: jest.fn().mockReturnValue('hashed') },
        },
        {
          provide: AuthEventBus,
          useValue: {
            publishUserRegistered: jest.fn(),
            publishUserLoggedIn: jest.fn(),
            publishUserLoggedOut: jest.fn(),
            publishRefreshTokenRotated: jest.fn(),
            publishRefreshTokenReused: jest.fn(),
            publishPasswordChanged: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
    users = module.get(UserRepository);
    sessions = module.get(SessionRepository);
    passwords = module.get(PasswordService);
    events = module.get(AuthEventBus);
  });

  describe('refresh token reuse detection', () => {
    const liveSession = {
      id: 's1',
      userId: 'u1',
      refreshTokenHash: 'different-hash',
      expiresAt: new Date(Date.now() + 3_600_000),
      revokedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      lastUsedAt: null,
      deviceName: null,
      userAgent: null,
      ipAddress: null,
      publicKeys: null,
    };

    it('revokes the session and signals compromise when a superseded token is replayed', async () => {
      // Regression: replaying a rotated-out token used to throw a generic
      // INVALID_REFRESH_TOKEN with no revocation — an attacker holding a
      // stolen old token could keep probing indefinitely.
      sessions.findByRefreshTokenHash.mockResolvedValue(undefined);
      sessions.findById.mockResolvedValue(liveSession);

      await expect(
        service.refresh({
          refreshToken: 'stolen-superseded-token',
          meta: { ip: null, userAgent: null },
        }),
      ).rejects.toThrow('Refresh token is unknown.');

      expect(sessions.revoke).toHaveBeenCalledWith('s1');
      expect(events.publishRefreshTokenReused).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u1', sessionId: 's1' }),
      );
    });

    it('does not revoke when no live session matches the sid', async () => {
      sessions.findByRefreshTokenHash.mockResolvedValue(undefined);
      sessions.findById.mockResolvedValue(undefined);

      await expect(
        service.refresh({
          refreshToken: 'forged-token',
          meta: { ip: null, userAgent: null },
        }),
      ).rejects.toThrow('Refresh token is unknown.');

      expect(sessions.revoke).not.toHaveBeenCalled();
      expect(events.publishRefreshTokenReused).not.toHaveBeenCalled();
    });

    it('signals reuse when a revoked session token is presented again', async () => {
      sessions.findByRefreshTokenHash.mockResolvedValue({
        ...liveSession,
        revokedAt: new Date(),
      });

      await expect(
        service.refresh({
          refreshToken: 'current-but-revoked-token',
          meta: { ip: null, userAgent: null },
        }),
      ).rejects.toThrow('Refresh token has been revoked.');

      expect(events.publishRefreshTokenReused).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u1', sessionId: 's1' }),
      );
    });
  });

  describe('login opens a session with the configured TTL', () => {
    it('persists expiresAt ~SESSION_DEFAULT_TTL_SECONDS in the future (milliseconds, not seconds)', async () => {
      const startedAt = Date.now();

      const result = await service.login({
        email: 'test@test.com',
        password: 'correct-horse',
        meta: { ip: null, userAgent: null },
      });

      const expectedTtlMs = SESSION_DEFAULT_TTL_SECONDS * 1000;
      const actualTtlMs = result.session.expiresAt.getTime() - startedAt;

      // The regression this guards against: treating the second-based
      // constant as milliseconds yields a ~29-second session lifetime.
      expect(actualTtlMs).toBeGreaterThanOrEqual(expectedTtlMs - 1000);
      expect(actualTtlMs).toBeLessThanOrEqual(expectedTtlMs + 1000);
    });
  });

  describe('register atomicity', () => {
    it('creates the user and identity inside one transaction', async () => {
      // Regression: register used to await users.create then
      // identities.createEmailIdentity on independent connections — an
      // identity failure left an orphaned user row that could not log in
      // or re-register. Both writes must now run on the SAME tx handle.
      const txHandle = {
        insert: jest.fn().mockReturnThis(),
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([{ id: 's-tx' }]),
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue(undefined),
      };
      const db = {
        transaction: jest
          .fn()
          .mockImplementation((cb: (tx: unknown) => Promise<unknown>) =>
            cb(txHandle),
          ),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          AuthService,
          {
            provide: EmailDomainService,
            useValue: {
              validateAddress: jest
                .fn()
                .mockImplementation((email: string) => Promise.resolve(email)),
            },
          },
          { provide: DATABASE, useValue: db },
          {
            provide: UserRepository,
            useValue: {
              findByEmailWithPassword: jest.fn().mockResolvedValue(undefined),
              create: jest.fn().mockResolvedValue(mockUser),
            },
          },
          {
            provide: IdentityRepository,
            useValue: {
              createEmailIdentity: jest.fn().mockResolvedValue(mockIdentity),
            },
          },
          { provide: SessionRepository, useValue: {} },
          {
            provide: PasswordService,
            useValue: { hash: jest.fn().mockResolvedValue('argon2$hash') },
          },
          {
            provide: TokenService,
            useValue: {
              signAccessToken: jest
                .fn()
                .mockResolvedValue({ token: 'a', expiresInSeconds: 900 }),
              signRefreshToken: jest
                .fn()
                .mockResolvedValue({ token: 'r', expiresInSeconds: 30 }),
            },
          },
          {
            provide: TokenHashService,
            useValue: { hash: jest.fn().mockReturnValue('hashed') },
          },
          {
            provide: AuthEventBus,
            useValue: {
              publishUserRegistered: jest.fn(),
              publishUserLoggedIn: jest.fn(),
            },
          },
        ],
      }).compile();

      const registerService = module.get<AuthService>(AuthService);

      await registerService.register({
        displayName: 'Test',
        email: 'new@test.com',
        password: 'long-enough-password',
        meta: { ip: null, userAgent: null },
      });

      expect(db.transaction).toHaveBeenCalledTimes(1);
      // The tx handle is forwarded so both writes share its fate.
      expect(module.get(UserRepository).create).toHaveBeenCalledWith(
        {
          displayName: 'Test',
          email: 'new@test.com',
          passwordHash: 'argon2$hash',
        },
        txHandle,
      );
      expect(
        module.get(IdentityRepository).createEmailIdentity,
      ).toHaveBeenCalledWith('u1', 'test@test.com', 'argon2$hash', txHandle);
    });

    it('does not publish UserRegistered when the transaction fails', async () => {
      const db = {
        transaction: jest
          .fn()
          .mockRejectedValue(new Error('identity insert failed')),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          AuthService,
          {
            provide: EmailDomainService,
            useValue: {
              validateAddress: jest
                .fn()
                .mockImplementation((email: string) => Promise.resolve(email)),
            },
          },
          { provide: DATABASE, useValue: db },
          {
            provide: UserRepository,
            useValue: {
              findByEmailWithPassword: jest.fn().mockResolvedValue(undefined),
            },
          },
          {
            provide: IdentityRepository,
            useValue: {},
          },
          { provide: SessionRepository, useValue: {} },
          {
            provide: PasswordService,
            useValue: { hash: jest.fn().mockResolvedValue('argon2$hash') },
          },
          {
            provide: TokenService,
            useValue: {
              signAccessToken: jest.fn(),
              signRefreshToken: jest.fn(),
            },
          },
          {
            provide: TokenHashService,
            useValue: { hash: jest.fn().mockReturnValue('hashed') },
          },
          {
            provide: AuthEventBus,
            useValue: { publishUserRegistered: jest.fn() },
          },
        ],
      }).compile();

      const failingService = module.get<AuthService>(AuthService);
      const events = module.get<AuthEventBus>(AuthEventBus);

      await expect(
        failingService.register({
          displayName: 'Test',
          email: 'boom@test.com',
          password: 'long-enough-password',
          meta: { ip: null, userAgent: null },
        }),
      ).rejects.toThrow('identity insert failed');
      expect(events.publishUserRegistered).not.toHaveBeenCalled();
    });
  });

  describe('active sessions', () => {
    it('lists active sessions with server-derived isCurrent and never exposes token hashes', async () => {
      const now = new Date();
      sessions.listActiveForUser.mockResolvedValue([
        {
          id: 's1',
          userId: 'u1',
          refreshTokenHash: 'secret-hash-1',
          deviceName: 'Workstation',
          userAgent: 'Mozilla/5.0 Chrome/120.0',
          ipAddress: '127.0.0.1',
          publicKeys: null,
          lastUsedAt: now,
          expiresAt: new Date(now.getTime() + 60_000),
          revokedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 's2',
          userId: 'u1',
          refreshTokenHash: 'secret-hash-2',
          deviceName: null,
          userAgent: 'Mozilla/5.0 Firefox/120.0',
          ipAddress: '10.0.0.2',
          publicKeys: null,
          lastUsedAt: null,
          expiresAt: new Date(now.getTime() + 60_000),
          revokedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      ]);

      const result = await service.listActiveSessions('u1', 's1');
      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({
        id: 's1',
        deviceName: 'Workstation',
        browser: 'Chrome',
        ip: '127.0.0.1',
        isCurrent: true,
      });
      expect(result[1]).toMatchObject({
        id: 's2',
        browser: 'Firefox',
        isCurrent: false,
      });
      expect(Object.keys(result[0])).not.toContain('refreshTokenHash');
      expect(Object.keys(result[0])).not.toContain('publicKeys');
    });

    it('revokes an owned session and throws 404 for unknown or unowned sessions', async () => {
      sessions.revokeOwned.mockResolvedValueOnce({
        id: 's2',
        userId: 'u1',
        refreshTokenHash: 'h',
        deviceName: null,
        userAgent: null,
        ipAddress: null,
        publicKeys: null,
        lastUsedAt: null,
        expiresAt: new Date(),
        revokedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await service.revokeSession('u1', 's2');
      expect(sessions.revokeOwned).toHaveBeenCalledWith('s2', 'u1');
      expect(events.publishUserLoggedOut).toHaveBeenCalledWith('u1', 's2');

      sessions.revokeOwned.mockResolvedValueOnce(undefined);
      await expect(
        service.revokeSession('u1', 'other-users-sid'),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'AUTH.SESSION_NOT_FOUND' },
      });
    });
  });

  describe('changePassword', () => {
    it('rejects when user is missing, deleted, or inactive', async () => {
      users.findByIdWithPassword.mockResolvedValueOnce(undefined);
      await expect(
        service.changePassword('u1', 'old-pass', 'New-Pass-2026!'),
      ).rejects.toMatchObject({
        status: 401,
        response: { code: 'AUTH.UNAUTHENTICATED' },
      });

      users.findByIdWithPassword.mockResolvedValueOnce({
        ...mockUser,
        status: 'SUSPENDED',
      });
      await expect(
        service.changePassword('u1', 'old-pass', 'New-Pass-2026!'),
      ).rejects.toMatchObject({
        status: 401,
        response: { code: 'AUTH.UNAUTHENTICATED' },
      });
    });

    it('rejects wrong current password with 400 AUTH.INVALID_CURRENT_PASSWORD without mutating state', async () => {
      passwords.verify.mockResolvedValueOnce(false);

      await expect(
        service.changePassword('u1', 'wrong-pass', 'New-Pass-2026!'),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'AUTH.INVALID_CURRENT_PASSWORD' },
      });

      expect(passwords.hash).not.toHaveBeenCalled();
      expect(db.transaction).not.toHaveBeenCalled();
      expect(events.publishPasswordChanged).not.toHaveBeenCalled();
    });

    it('rotates password hash on user and EMAIL identity, revokes all live sessions in one tx, and publishes PasswordChanged post-commit', async () => {
      passwords.verify.mockResolvedValueOnce(true);
      passwords.hash.mockResolvedValueOnce('argon2$new-hash');
      sessions.listLiveForUser.mockResolvedValueOnce([
        { ...persistedSession(), id: 's1' },
        { ...persistedSession(), id: 's2' },
      ]);

      const result = await service.changePassword(
        'u1',
        'Old-Pass-2026!',
        'New-Pass-2026!',
      );

      expect(passwords.verify).toHaveBeenCalledWith(
        'argon2$hash',
        'Old-Pass-2026!',
      );
      expect(passwords.hash).toHaveBeenCalledWith('New-Pass-2026!');
      expect(db.transaction).toHaveBeenCalledTimes(1);
      expect(tx.update).toHaveBeenCalledTimes(2);
      expect(tx.set).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          passwordHash: 'argon2$new-hash',
          updatedAt: expect.any(Date) as Date,
        }),
      );
      expect(tx.set).toHaveBeenNthCalledWith(2, {
        passwordHash: 'argon2$new-hash',
      });
      expect(sessions.listLiveForUser).toHaveBeenCalledWith('u1', tx);
      expect(sessions.revoke).toHaveBeenCalledTimes(2);
      expect(sessions.revoke).toHaveBeenCalledWith('s1', tx);
      expect(sessions.revoke).toHaveBeenCalledWith('s2', tx);
      expect(events.publishPasswordChanged).toHaveBeenCalledWith('u1', [
        's1',
        's2',
      ]);
      expect(result).toEqual({
        revokedSessionIds: ['s1', 's2'],
        requiresReauthentication: true,
      });
    });

    it('does not publish PasswordChanged if the transaction fails', async () => {
      passwords.verify.mockResolvedValueOnce(true);
      passwords.hash.mockResolvedValueOnce('argon2$new-hash');
      db.transaction.mockRejectedValueOnce(new Error('tx failed'));

      await expect(
        service.changePassword('u1', 'Old-Pass-2026!', 'New-Pass-2026!'),
      ).rejects.toThrow('tx failed');
      expect(events.publishPasswordChanged).not.toHaveBeenCalled();
    });
  });
});
