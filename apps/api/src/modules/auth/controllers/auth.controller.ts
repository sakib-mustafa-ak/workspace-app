import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';

import { CurrentUser } from '../decorators/current-user.decorator';
import { Public } from '../decorators/public.decorator';
import { AllowUnverified } from '../decorators/allow-unverified.decorator';
import { Throttle } from '@nestjs/throttler';
import type { CurrentUser as CurrentUserModel } from '../interfaces/current-user.interface';
import {
  AuthResponseDto,
  ChangePasswordResponseDto,
  SessionSummaryDto,
  UserProfileDto,
} from '../dto/auth-response.dto';
import { ChangePasswordDto } from '../dto/change-password.dto';
import { AuthErrorCode, AuthException } from '../errors/auth.errors';
import { LoginDto } from '../dto/login.dto';
import { RefreshDto } from '../dto/refresh.dto';
import { RegisterDto } from '../dto/register.dto';
import { RequestPasswordResetDto } from '../dto/request-password-reset.dto';
import { RequestVerificationDto } from '../dto/request-verification.dto';
import { ResetPasswordDto } from '../dto/reset-password.dto';
import { VerifyEmailDto } from '../dto/verify-email.dto';
import { AuthService } from '../services/auth.service';
import { EmailVerificationService } from '../services/email-verification.service';
import { PasswordResetService } from '../services/password-reset.service';

/**
 * Transport-layer controller for the Authentication bounded context.
 *
 * The blueprint (Part V-A, Part IX) is explicit:
 *  - Endpoints describe **business capabilities**, not database rows.
 *  - Controllers stay thin: validate, call service, return DTO.
 *  - Token / session / event decisions live in `AuthService`.
 *  - Public routes opt out of the global JWT guard with `@Public()`;
 *    the protected route lets the global guard populate `request.user`.
 *
 * Errors come back through `BusinessExceptionFilter`; the global filter
 * already maps `AuthException` codes to the standard error envelope.
 */
@ApiTags('Auth')
@Controller({
  path: 'auth',
  version: '1',
})
export class AuthController {
  private readonly logger = new Logger(AuthController.name);
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(EmailVerificationService)
    private readonly emailVerification: EmailVerificationService,
    @Inject(PasswordResetService)
    private readonly passwordReset: PasswordResetService,
  ) {}

  /**
   * Begin a brand-new account, identity and first session in one go.
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Register a new account',
    description:
      'Creates the user, the email identity, and the first refresh session in a single transaction.',
  })
  @ApiCreatedResponse({
    description: 'Account created.',
    type: AuthResponseDto,
  })
  @ApiConflictResponse({
    description: 'Email already exists.',
  })
  @ApiUnauthorizedResponse({ description: 'Required headers missing.' })
  public async register(
    @Body() body: RegisterDto,
    @Req() request: Request,
  ): Promise<AuthResponseDto> {
    const result = await this.auth.register({
      displayName: body.displayName,
      email: body.email,
      password: body.password,
      meta: clientMetaFrom(request),
    });
    // The account already committed. A mail outage must not report account
    // creation as failed or make a second signup create a confusing conflict.
    try {
      await this.emailVerification.requestVerification({
        userId: result.user.id,
        email: result.user.email,
      });
    } catch {
      this.logger.error(
        'Signup verification delivery failed; the user can request a fresh link.',
      );
    }
    return toAuthResponse(result);
  }

  /**
   * Verify credentials, issue tokens and a session row.
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Email + password login' })
  @ApiOkResponse({
    description: 'Authenticated.',
    type: AuthResponseDto,
  })
  @ApiUnauthorizedResponse({
    description: 'Credentials are invalid.',
  })
  @ApiForbiddenResponse({
    description: 'Account is suspended or deleted.',
  })
  public async login(
    @Body() body: LoginDto,
    @Req() request: Request,
  ): Promise<AuthResponseDto> {
    const result = await this.auth.login({
      email: body.email,
      password: body.password,
      meta: clientMetaFrom(request),
    });
    return toAuthResponse(result);
  }

  /**
   * Rotate the refresh token. Always issues a fresh access/refresh pair
   * and revokes the previous refresh token regardless of outcome.
   */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate refresh token' })
  @ApiOkResponse({
    description: 'Tokens refreshed.',
    type: AuthResponseDto,
  })
  @ApiUnauthorizedResponse({
    description: 'Refresh token is invalid, revoked, or expired.',
  })
  public async refresh(
    @Body() body: RefreshDto,
    @Req() request: Request,
  ): Promise<AuthResponseDto> {
    const result = await this.auth.refresh({
      refreshToken: body.refreshToken,
      meta: clientMetaFrom(request),
    });
    return toAuthResponse(result);
  }

  /**
   * Best-effort logout: revokes the session owning the supplied refresh
   * token. Returns 204 unconditionally to avoid leaking token validity.
   */
  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Logout',
    description:
      'Revokes the refresh session if one matches. Idempotent; returns 204 in all cases to avoid revealing whether a token was ever valid.',
  })
  @ApiNoContentResponse({ description: 'Logout acknowledged.' })
  public async logout(@Body() body: RefreshDto): Promise<void> {
    await this.auth.logout({ refreshToken: body.refreshToken });
  }

  /**
   * Issue a fresh verification email for the supplied address.
   *
   * Returns 202 in every legitimate case to avoid leaking whether an
   * account exists (Part IX-API Standards). The mail is dispatched
   * through the configured `MailProvider`. The flow deliberately
   * accepts the email in the body rather than reading from the JWT
   * since the link is for the address the user typed in — Part V-A
   * "Email Verification" flow step 1.
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('request-verification')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Request an email verification link',
  })
  @ApiAcceptedResponse({ description: 'Request accepted.' })
  public async requestVerification(
    @Body() body: RequestVerificationDto,
  ): Promise<void> {
    await this.emailVerification.requestVerificationForEmail(body.email);
  }

  /**
   * Resolve a verification token (selector.verifier) into the matching
   * user and mark their email verified. The flow is public so a click
   * straight from the email link works without an existing session.
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify an email address from a token link' })
  @ApiOkResponse({
    description: 'Email verified.',
    schema: {
      type: 'object',
      properties: {
        userId: { type: 'string', format: 'uuid' },
        email: { type: 'string', format: 'email' },
      },
    },
  })
  @ApiGoneResponse({
    description: 'Token expired or already consumed.',
  })
  @ApiConflictResponse({
    description: 'Verification could not be completed.',
  })
  @ApiUnauthorizedResponse({
    description: 'Verification token is malformed or unknown.',
  })
  public async verifyEmail(
    @Body() body: VerifyEmailDto,
  ): Promise<{ userId: string; email: string }> {
    return this.emailVerification.verify({ token: body.token });
  }

  /**
   * Issue a fresh password-reset email for the supplied address.
   *
   * Always 202; per Part IX-API Standards the API never reveals
   * whether the address actually maps to a user. No authentication
   * required (Part V-A "Password Reset").
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('request-password-reset')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Request a password-reset link',
  })
  @ApiAcceptedResponse({ description: 'Request accepted.' })
  public async requestPasswordReset(
    @Body() body: RequestPasswordResetDto,
    @Req() request: Request,
  ): Promise<void> {
    const meta = clientMetaFrom(request);
    await this.passwordReset.requestResetForEmail({
      email: body.email,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }

  /**
   * Consume the reset token, rotate the password hash, and revoke
   * every live session for the user. Public because the security
   * model intentionally allows the link recipient to land on this
   * endpoint without a current session (Part V-A "Password Reset").
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reset the password using a token',
  })
  @ApiOkResponse({
    description: 'Password changed. All sessions revoked.',
    schema: {
      type: 'object',
      properties: {
        userId: { type: 'string', format: 'uuid' },
        revokedSessionIds: {
          type: 'array',
          items: { type: 'string', format: 'uuid' },
        },
      },
    },
  })
  @ApiGoneResponse({
    description: 'Token expired or already consumed.',
  })
  @ApiBadRequestResponse({
    description: 'Token malformed or password too weak.',
  })
  public async resetPassword(
    @Body() body: ResetPasswordDto,
    @Req() request: Request,
  ): Promise<{ userId: string; revokedSessionIds: readonly string[] }> {
    const meta = clientMetaFrom(request);
    return this.passwordReset.consumeReset({
      token: body.token,
      newPassword: body.newPassword,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }

  /**
   * Return the authenticated subject. Pulled fresh from the DB on every
   * call so status changes propagate immediately (no stale-cache risk).
   *
   * Authentication is enforced at the module level by `JwtAuthGuard`,
   * which populates `request.user`. The `@CurrentUser()` decorator
   * reads that context, so no per-method `@UseGuards()` is required.
   */
  @Get('me')
  @AllowUnverified()
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current authenticated user' })
  @ApiOkResponse({
    description: 'Current user profile.',
    type: UserProfileDto,
  })
  @ApiUnauthorizedResponse({
    description: 'Missing or invalid bearer token.',
  })
  public async me(
    @CurrentUser() user: CurrentUserModel,
  ): Promise<UserProfileDto> {
    const fresh = await this.auth.loadCurrentUser(user.id);
    return {
      id: fresh.id,
      displayName: fresh.displayName,
      email: fresh.email,
      status: fresh.status,
      emailVerifiedAt: fresh.emailVerifiedAt
        ? fresh.emailVerifiedAt.toISOString()
        : null,
      isAdmin: fresh.isAdmin,
    };
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Change password for authenticated user' })
  @ApiOkResponse({
    description: 'Password changed. All sessions revoked.',
    type: ChangePasswordResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Current password is incorrect or new password is too weak.',
  })
  @ApiUnauthorizedResponse({
    description: 'Missing, invalid, or revoked session token.',
  })
  @ApiForbiddenResponse({
    description: 'Email not verified or impersonation session not permitted.',
  })
  public async changePassword(
    @CurrentUser() user: CurrentUserModel,
    @Body() body: ChangePasswordDto,
  ): Promise<ChangePasswordResponseDto> {
    assertNotImpersonating(
      user,
      'Impersonation sessions cannot change account passwords.',
    );
    return this.auth.changePassword(
      user.id,
      body.currentPassword,
      body.newPassword,
    );
  }

  @Get('sessions')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List active sessions for the authenticated user' })
  @ApiOkResponse({ type: [SessionSummaryDto] })
  @ApiForbiddenResponse({
    description: 'Email not verified or impersonation session not permitted.',
  })
  public async listSessions(
    @CurrentUser() user: CurrentUserModel,
  ): Promise<SessionSummaryDto[]> {
    assertNotImpersonating(
      user,
      'Impersonation sessions cannot list account sessions.',
    );
    const list = await this.auth.listActiveSessions(
      user.id,
      user.sessionId ?? null,
    );
    return list.map((s) => ({
      id: s.id,
      deviceName: s.deviceName,
      browser: s.browser,
      ip: s.ip,
      lastActiveAt: s.lastActiveAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      isCurrent: s.isCurrent,
    }));
  }

  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke one of the authenticated user sessions' })
  @ApiNoContentResponse({ description: 'Session revoked.' })
  @ApiForbiddenResponse({
    description: 'Email not verified or impersonation session not permitted.',
  })
  public async revokeSession(
    @CurrentUser() user: CurrentUserModel,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    assertNotImpersonating(
      user,
      'Impersonation sessions cannot revoke account sessions.',
    );
    await this.auth.revokeSession(user.id, id);
  }
}

// ───────────────────────────────────────────────────────────────────────
// Pure helpers — kept here so this file owns transport-shape choices;
// `AuthService` never imports from this module.
// ───────────────────────────────────────────────────────────────────────

function assertNotImpersonating(user: CurrentUserModel, message: string): void {
  if (user.impersonatorId) {
    throw new AuthException(AuthErrorCode.FORBIDDEN, message);
  }
}

/**
 * Best-effort extraction of connection metadata so audit-logging later
 * has IP + UA. Both fields stay nullable; auth must never block on
 * missing headers (proxies strip `X-Forwarded-For`, mobile clients
 * may omit User-Agent, etc.).
 *
 * `request.socket.remoteAddress` is the raw socket peer; once a
 * trusted reverse proxy is in front of the API it should set
 * `trust proxy` on the Express app and standard `request.ip` will
 * be wired up. Until then the leftmost `X-Forwarded-For` is the
 * safest signal that survives one proxy hop.
 */
function clientMetaFrom(request: Request): {
  ip: string | null;
  userAgent: string | null;
} {
  const ipHeader = request.headers['x-forwarded-for'];
  const rawSocketIp = request.socket?.remoteAddress ?? null;
  const ip =
    typeof ipHeader === 'string' ? ipHeader.split(',')[0].trim() : rawSocketIp;
  const uaHeader = request.headers['user-agent'];
  const userAgent = typeof uaHeader === 'string' ? uaHeader : null;
  return { ip: ip ?? null, userAgent };
}

/**
 * Shape the canonical service result into the published `AuthResponseDto`.
 *
 * Decoupling lets the service move fields around freely (e.g. add a
 * multi-tenant claim without touching controllers).
 */
function toAuthResponse(
  result: Awaited<ReturnType<AuthService['register']>>,
): AuthResponseDto {
  return {
    user: {
      id: result.user.id,
      displayName: result.user.displayName,
      email: result.user.email,
      status: result.user.status,
      emailVerifiedAt: result.user.emailVerifiedAt
        ? result.user.emailVerifiedAt.toISOString()
        : null,
      isAdmin: result.user.isAdmin,
    },
    tokens: {
      accessToken: result.tokens.accessToken,
      accessTokenExpiresInSeconds: result.tokens.accessTokenExpiresInSeconds,
      refreshToken: result.tokens.refreshToken,
      refreshTokenExpiresInSeconds: result.tokens.refreshTokenExpiresInSeconds,
    },
  };
}
