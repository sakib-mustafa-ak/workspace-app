import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtAuthGuard } from './jwt-auth.guard';
import { ALLOW_UNVERIFIED_KEY } from '../decorators/allow-unverified.decorator';
import { SessionRepository } from '../repositories/session.repository';
import { UserRepository } from '../repositories/user.repository';
import { TokenService } from '../services/token.service';

interface SetupOptions {
  verified?: boolean;
  allowUnverified?: boolean;
  authenticated?: boolean;
  tokenPayload?: {
    sub: string;
    sid?: string;
    impersonatorId?: string;
  };
  user?: {
    id: string;
    status: string;
    deletedAt: Date | null;
    emailVerifiedAt: Date | null;
    isAdmin?: boolean;
  } | null;
  impersonator?: {
    id: string;
    status: string;
    deletedAt: Date | null;
    isAdmin: boolean;
  } | null;
  session?: {
    id: string;
    userId: string;
    revokedAt: Date | null;
    expiresAt: Date;
  } | null;
}

describe('JwtAuthGuard', () => {
  function setup(opts: SetupOptions = {}) {
    const verified = opts.verified ?? true;
    const allowUnverified = opts.allowUnverified ?? false;
    const authenticated = opts.authenticated ?? true;

    const handler = () => {};
    if (allowUnverified) {
      Reflect.defineMetadata(ALLOW_UNVERIFIED_KEY, true, handler);
    }
    const request = {
      headers: { authorization: authenticated ? 'Bearer test-token' : '' },
    };
    const context = {
      getHandler: () => handler,
      getClass: () => class Controller {},
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;

    const tokenPayload = opts.tokenPayload ?? { sub: 'user', sid: 'sess-1' };
    const targetUser =
      opts.user === undefined
        ? {
            id: 'user',
            email: 'user@example.test',
            displayName: 'Test User',
            status: 'ACTIVE',
            deletedAt: null,
            emailVerifiedAt: verified ? new Date() : null,
            isAdmin: false,
          }
        : opts.user;

    const findByIdWithPassword = jest.fn().mockImplementation((id: string) => {
      if (targetUser && id === targetUser.id)
        return Promise.resolve(targetUser);
      if (opts.impersonator && id === opts.impersonator.id) {
        return Promise.resolve(opts.impersonator);
      }
      return Promise.resolve(undefined);
    });

    const sessionRow =
      opts.session === undefined
        ? {
            id: 'sess-1',
            userId: 'user',
            revokedAt: null,
            expiresAt: new Date(Date.now() + 60_000),
          }
        : opts.session;

    const findSessionById = jest
      .fn()
      .mockResolvedValue(sessionRow ?? undefined);

    const guard = new JwtAuthGuard(
      new Reflector(),
      {
        verifyAccessToken: jest.fn().mockResolvedValue(tokenPayload),
      } as unknown as TokenService,
      { findByIdWithPassword } as unknown as UserRepository,
      { findById: findSessionById } as unknown as SessionRepository,
    );

    return { guard, context, request, findSessionById, findByIdWithPassword };
  }

  it('blocks unverified accounts with a 403, not a refresh-triggering 401', async () => {
    const { guard, context } = setup({ verified: false });
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      response: { code: 'AUTH.EMAIL_NOT_VERIFIED' },
      status: 403,
    });
  });

  it('allows verified users and attaches server-derived sessionId', async () => {
    const { guard, context, request } = setup({ verified: true });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(
      (
        request as unknown as {
          user: { sessionId: string | null; impersonatorId: string | null };
        }
      ).user,
    ).toMatchObject({
      id: 'user',
      sessionId: 'sess-1',
      impersonatorId: null,
    });
  });

  it('allows unverified users to load their account status', async () => {
    const { guard, context } = setup({
      verified: false,
      allowUnverified: true,
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('never lets the unverified exception bypass authentication', async () => {
    const { guard, context } = setup({
      verified: false,
      allowUnverified: true,
      authenticated: false,
    });
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 401,
    });
  });

  it('rejects tokens missing both sid and impersonatorId (fail closed)', async () => {
    const { guard, context } = setup({ tokenPayload: { sub: 'user' } });
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      response: { code: 'AUTH.UNAUTHENTICATED' },
      status: 401,
    });
  });

  it('rejects tokens carrying both sid and impersonatorId', async () => {
    const { guard, context } = setup({
      tokenPayload: { sub: 'user', sid: 'sess-1', impersonatorId: 'admin-1' },
      impersonator: {
        id: 'admin-1',
        status: 'ACTIVE',
        deletedAt: null,
        isAdmin: true,
      },
    });
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      response: { code: 'AUTH.UNAUTHENTICATED' },
      status: 401,
    });
  });

  it('rejects missing, cross-user, revoked, and expired sessions with 401', async () => {
    for (const session of [
      null,
      {
        id: 'sess-1',
        userId: 'other-user',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      },
      {
        id: 'sess-1',
        userId: 'user',
        revokedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      },
      {
        id: 'sess-1',
        userId: 'user',
        revokedAt: null,
        expiresAt: new Date(Date.now() - 1000),
      },
    ]) {
      const { guard, context } = setup({ session });
      await expect(guard.canActivate(context)).rejects.toMatchObject({
        response: { code: 'AUTH.UNAUTHENTICATED' },
        status: 401,
      });
    }
  });

  it('allows valid admin impersonation tokens and sets sessionId=null + impersonatorId', async () => {
    const { guard, context, request } = setup({
      tokenPayload: { sub: 'user', impersonatorId: 'admin-1' },
      impersonator: {
        id: 'admin-1',
        status: 'ACTIVE',
        deletedAt: null,
        isAdmin: true,
      },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(
      (
        request as unknown as {
          user: { sessionId: string | null; impersonatorId: string | null };
        }
      ).user,
    ).toMatchObject({
      id: 'user',
      sessionId: null,
      impersonatorId: 'admin-1',
    });
  });

  it('rejects impersonation tokens when impersonator is missing, deleted, suspended, demoted, or self', async () => {
    for (const impersonator of [
      null,
      { id: 'admin-1', status: 'ACTIVE', deletedAt: new Date(), isAdmin: true },
      { id: 'admin-1', status: 'SUSPENDED', deletedAt: null, isAdmin: true },
      { id: 'admin-1', status: 'ACTIVE', deletedAt: null, isAdmin: false },
    ]) {
      const { guard, context } = setup({
        tokenPayload: { sub: 'user', impersonatorId: 'admin-1' },
        impersonator,
      });
      await expect(guard.canActivate(context)).rejects.toMatchObject({
        response: { code: 'AUTH.UNAUTHENTICATED' },
        status: 401,
      });
    }

    const selfAttempt = setup({
      tokenPayload: { sub: 'user', impersonatorId: 'user' },
      user: {
        id: 'user',
        status: 'ACTIVE',
        deletedAt: null,
        emailVerifiedAt: new Date(),
        isAdmin: true,
      },
    });
    await expect(
      selfAttempt.guard.canActivate(selfAttempt.context),
    ).rejects.toMatchObject({
      response: { code: 'AUTH.UNAUTHENTICATED' },
      status: 401,
    });
  });
});
