import type { Request } from 'express';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuthController } from './auth.controller';
import { ChangePasswordDto } from '../dto/change-password.dto';
import { AuthService } from '../services/auth.service';
import { EmailVerificationService } from '../services/email-verification.service';
import { PasswordResetService } from '../services/password-reset.service';

describe('signup verification dispatch', () => {
  it.each([false, true])(
    'keeps a created account recoverable when mail fails=%s',
    async (fail) => {
      const verification = {
        requestVerification: fail
          ? jest.fn().mockRejectedValue(new Error('mail unavailable'))
          : jest.fn().mockResolvedValue(undefined),
      };
      const auth = {
        register: jest.fn().mockResolvedValue({
          user: {
            id: 'user',
            displayName: 'Test',
            email: 'test@example.test',
            status: 'ACTIVE',
            emailVerifiedAt: null,
          },
          tokens: { accessToken: 'access', refreshToken: 'refresh' },
        }),
      };
      const controller = new AuthController(
        auth as unknown as AuthService,
        verification as unknown as EmailVerificationService,
        {} as PasswordResetService,
      );
      const result = await controller.register(
        {
          displayName: 'Test',
          email: 'test@example.test',
          password: 'Test-only-password1!',
        },
        { headers: {} } as Request,
      );
      expect(result.user.emailVerifiedAt).toBeNull();
      expect(verification.requestVerification).toHaveBeenCalledWith({
        userId: 'user',
        email: 'test@example.test',
      });
    },
  );

  it('lists and revokes sessions using caller userId and server-derived sessionId', async () => {
    const now = new Date('2026-12-10T00:00:00.000Z');
    const auth = {
      listActiveSessions: jest.fn().mockResolvedValue([
        {
          id: 's-cur',
          deviceName: 'Laptop',
          browser: 'Chrome',
          ip: '127.0.0.1',
          lastActiveAt: now,
          createdAt: now,
          expiresAt: new Date(now.getTime() + 60_000),
          isCurrent: true,
        },
      ]),
      revokeSession: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new AuthController(
      auth as unknown as AuthService,
      {} as EmailVerificationService,
      {} as PasswordResetService,
    );

    const list = await controller.listSessions({
      id: 'u1',
      sessionId: 's-cur',
    } as never);
    expect(auth.listActiveSessions).toHaveBeenCalledWith('u1', 's-cur');
    expect(list).toEqual([
      {
        id: 's-cur',
        deviceName: 'Laptop',
        browser: 'Chrome',
        ip: '127.0.0.1',
        lastActiveAt: now.toISOString(),
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 60_000).toISOString(),
        isCurrent: true,
      },
    ]);

    await controller.revokeSession({ id: 'u1' } as never, 's-other');
    expect(auth.revokeSession).toHaveBeenCalledWith('u1', 's-other');
  });

  it('changes password for non-impersonated caller and returns reauth payload', async () => {
    const auth = {
      changePassword: jest.fn().mockResolvedValue({
        revokedSessionIds: ['s1', 's2'],
        requiresReauthentication: true,
      }),
    };
    const controller = new AuthController(
      auth as unknown as AuthService,
      {} as EmailVerificationService,
      {} as PasswordResetService,
    );

    const res = await controller.changePassword(
      { id: 'u1', sessionId: 's1', impersonatorId: null } as never,
      {
        currentPassword: 'Old-Password-1!',
        newPassword: 'New-Password-2!',
      },
    );

    expect(auth.changePassword).toHaveBeenCalledWith(
      'u1',
      'Old-Password-1!',
      'New-Password-2!',
    );
    expect(res).toEqual({
      revokedSessionIds: ['s1', 's2'],
      requiresReauthentication: true,
    });
  });

  it('rejects change-password, listSessions, and revokeSession for impersonation tokens with 403 AUTH.FORBIDDEN', async () => {
    const auth = {
      changePassword: jest.fn(),
      listActiveSessions: jest.fn(),
      revokeSession: jest.fn(),
    };
    const controller = new AuthController(
      auth as unknown as AuthService,
      {} as EmailVerificationService,
      {} as PasswordResetService,
    );
    const impersonatedUser = {
      id: 'u1',
      sessionId: null,
      impersonatorId: 'admin-1',
    } as never;

    await expect(
      controller.changePassword(impersonatedUser, {
        currentPassword: 'Old-Password-1!',
        newPassword: 'New-Password-2!',
      }),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'AUTH.FORBIDDEN' },
    });
    await expect(
      controller.listSessions(impersonatedUser),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'AUTH.FORBIDDEN' },
    });
    await expect(
      controller.revokeSession(impersonatedUser, 's1'),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'AUTH.FORBIDDEN' },
    });

    expect(auth.changePassword).not.toHaveBeenCalled();
    expect(auth.listActiveSessions).not.toHaveBeenCalled();
    expect(auth.revokeSession).not.toHaveBeenCalled();
  });

  it('validates ChangePasswordDto rules for currentPassword and newPassword', async () => {
    const valid = await validate(
      plainToInstance(ChangePasswordDto, {
        currentPassword: 'Old-Password-1!',
        newPassword: 'Str0ng-New-Password!',
      }),
    );
    expect(valid).toHaveLength(0);

    for (const invalid of [
      { currentPassword: '', newPassword: 'Str0ng-New-Password!' },
      { currentPassword: 'Old-Password-1!', newPassword: 'short' },
      { currentPassword: 'Old-Password-1!', newPassword: 'weakpassword123!' },
      { currentPassword: 'Old-Password-1!', newPassword: 'NoDigitsHere!!' },
      { currentPassword: 'Old-Password-1!', newPassword: 'NoSymbols12345' },
    ]) {
      const errs = await validate(plainToInstance(ChangePasswordDto, invalid));
      expect(errs.length).toBeGreaterThan(0);
    }
  });
});
