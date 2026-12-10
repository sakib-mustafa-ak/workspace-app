import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuthController } from './controllers/auth.controller';
import { AdminGuard } from './guards/admin.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { MAIL_PROVIDER, RecordingMailProvider } from './mail/mail.provider';
import { ResendMailProvider } from './mail/resend-mail.provider';
import { GmailMailProvider } from './mail/gmail-mail.provider';
import { EmailVerificationTokenRepository } from './repositories/email-verification-token.repository';
import { IdentityRepository } from './repositories/identity.repository';
import { PasswordResetTokenRepository } from './repositories/password-reset-token.repository';
import { SessionRepository } from './repositories/session.repository';
import { UserRepository } from './repositories/user.repository';
import { AuthService } from './services/auth.service';
import { EmailVerificationService } from './services/email-verification.service';
import { PasswordResetService } from './services/password-reset.service';
import { PasswordService } from './services/password.service';
import { TokenHashService } from './services/token-hash.service';
import { TokenService } from './services/token.service';
import { AuthEventBus } from './events/auth.events';
import {
  EmailDomainService,
  MailDomainDns,
  EMAIL_DNS,
} from './services/email-domain.service';
import { DevMailController } from './controllers/dev-mail.controller';

/**
 * Authentication bounded-context module.
 *
 * Composition (per Part V-A "Authentication Responsibilities"):
 *
 *   Controllers        → AuthController            — wire shape only
 *   Services           → AuthService + helpers
 *                        + EmailVerificationService
 *   Repositories       → User / Identity / Session
 *                        + EmailVerificationToken
 *   Provider           → RecordingMailProvider     — Phase 1 mail sink
 *   Cross-cutting      → JwtAuthGuard + AuthEventBus
 *
 * The module deliberately does NOT register a `JwtAuthGuard` globally.
 * `AppModule` mounts that as `APP_GUARD` so opting out is `@Public()`.
 *
 * Exports:
 *   - `AuthService` — call sites in *other* modules consume only this.
 *   - `JwtAuthGuard` — keeps the guard instance inside the module so
 *     controllers in other contexts can `@UseGuards(JwtAuthGuard)` if
 *     a single endpoint ever opts in differently. App-level global
 *     is what `AppModule` does today.
 *   - `AuthEventBus` — `Notifications`, `Audit`, `Analytics` subscribe
 *     here in later phases. Keep the export now so adding subscribers
 *     later is wiring-only.
 *
 * Imports:
 *   - `ConfigModule` is global (AppModule) so we do not re-import it.
 *   - `DatabaseModule` is global (AppModule) — repositories resolve
 *     via the `DATABASE` token with `@Inject(DATABASE)`.
 */
@Module({
  controllers: [AuthController, DevMailController],
  providers: [
    // Services
    AuthService,
    EmailDomainService,
    { provide: EMAIL_DNS, useClass: MailDomainDns },
    EmailVerificationService,
    PasswordResetService,
    PasswordService,
    TokenHashService,
    TokenService,
    // Repositories
    UserRepository,
    IdentityRepository,
    SessionRepository,
    EmailVerificationTokenRepository,
    PasswordResetTokenRepository,
    // Mail provider — abstract (MAIL_PROVIDER), concrete (Recorder or Resend)
    // When RESEND_API_KEY is configured, production email is sent via Resend;
    // otherwise the in-memory recorder captures messages for dev/test.
    RecordingMailProvider,
    ResendMailProvider,
    GmailMailProvider,
    {
      provide: MAIL_PROVIDER,
      useFactory: (
        recorder: RecordingMailProvider,
        resend: ResendMailProvider,
        gmail: GmailMailProvider,
        config: ConfigService,
      ) =>
        config.get('mail.provider') === 'gmail'
          ? gmail
          : config.get('mail.provider') === 'resend'
            ? resend
            : recorder,
      inject: [
        RecordingMailProvider,
        ResendMailProvider,
        GmailMailProvider,
        ConfigService,
      ],
    },
    // Cross-cutting
    AuthEventBus,
    JwtAuthGuard,
    AdminGuard,
  ],
  exports: [
    AuthService,
    JwtAuthGuard,
    AdminGuard,
    AuthEventBus,
    UserRepository,
    SessionRepository,
    MAIL_PROVIDER,
    TokenService,
  ],
})
export class AuthModule {}
