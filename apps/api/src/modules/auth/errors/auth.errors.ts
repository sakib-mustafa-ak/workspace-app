import { HttpException } from '@nestjs/common';

/**
 * Stable machine-readable codes for the authentication domain.
 *
 * These codes are part of the public API contract — clients branch on
 * them, never on translated message strings. Adding a new code is
 * non-breaking; renaming an existing one is breaking and requires a
 * new API major version.
 */
export const AuthErrorCode = {
  EMAIL_ALREADY_EXISTS: 'AUTH.EMAIL_ALREADY_EXISTS',
  INVALID_EMAIL_DOMAIN: 'AUTH.INVALID_EMAIL_DOMAIN',
  EMAIL_CHECK_UNAVAILABLE: 'AUTH.EMAIL_CHECK_UNAVAILABLE',
  INVALID_CREDENTIALS: 'AUTH.INVALID_CREDENTIALS',
  ACCOUNT_SUSPENDED: 'AUTH.ACCOUNT_SUSPENDED',
  ACCOUNT_DELETED: 'AUTH.ACCOUNT_DELETED',
  INVALID_REFRESH_TOKEN: 'AUTH.INVALID_REFRESH_TOKEN',
  REFRESH_TOKEN_EXPIRED: 'AUTH.REFRESH_TOKEN_EXPIRED',
  REFRESH_TOKEN_REVOKED: 'AUTH.REFRESH_TOKEN_REVOKED',
  SESSION_NOT_FOUND: 'AUTH.SESSION_NOT_FOUND',
  UNAUTHENTICATED: 'AUTH.UNAUTHENTICATED',
  FORBIDDEN: 'AUTH.FORBIDDEN',
  // ── Email verification (Part V-A) ────────────────────────────────
  INVALID_VERIFICATION_TOKEN: 'AUTH.INVALID_VERIFICATION_TOKEN',
  VERIFICATION_TOKEN_EXPIRED: 'AUTH.VERIFICATION_TOKEN_EXPIRED',
  VERIFICATION_TOKEN_CONSUMED: 'AUTH.VERIFICATION_TOKEN_CONSUMED',
  EMAIL_ALREADY_VERIFIED: 'AUTH.EMAIL_ALREADY_VERIFIED',
  EMAIL_NOT_VERIFIED: 'AUTH.EMAIL_NOT_VERIFIED',
  // ── Password reset / change (Part V-A) ──────────────────────────
  INVALID_CURRENT_PASSWORD: 'AUTH.INVALID_CURRENT_PASSWORD',
  INVALID_RESET_TOKEN: 'AUTH.INVALID_RESET_TOKEN',
  RESET_TOKEN_EXPIRED: 'AUTH.RESET_TOKEN_EXPIRED',
  RESET_TOKEN_CONSUMED: 'AUTH.RESET_TOKEN_CONSUMED',
} as const;

export type AuthErrorCode = (typeof AuthErrorCode)[keyof typeof AuthErrorCode];

const STATUS_BY_CODE: Readonly<Record<AuthErrorCode, number>> = {
  [AuthErrorCode.EMAIL_ALREADY_EXISTS]: 409,
  [AuthErrorCode.INVALID_EMAIL_DOMAIN]: 400,
  [AuthErrorCode.EMAIL_CHECK_UNAVAILABLE]: 503,
  [AuthErrorCode.INVALID_CREDENTIALS]: 401,
  [AuthErrorCode.ACCOUNT_SUSPENDED]: 403,
  [AuthErrorCode.ACCOUNT_DELETED]: 403,
  [AuthErrorCode.INVALID_REFRESH_TOKEN]: 401,
  [AuthErrorCode.REFRESH_TOKEN_EXPIRED]: 401,
  [AuthErrorCode.REFRESH_TOKEN_REVOKED]: 401,
  [AuthErrorCode.SESSION_NOT_FOUND]: 404,
  [AuthErrorCode.UNAUTHENTICATED]: 401,
  [AuthErrorCode.FORBIDDEN]: 403,
  // Verification errors are 400-class — the token simply doesn't match.
  // 401 would imply "must be authenticated", which is wrong for a public
  // endpoint. 410 for already-consumed, following conventional thinking:
  // the resource is gone. The endpoint stays 400 for malformed input
  // and 410 plus 422 for the consumption/already-verified edges.
  [AuthErrorCode.INVALID_VERIFICATION_TOKEN]: 400,
  [AuthErrorCode.VERIFICATION_TOKEN_EXPIRED]: 410,
  [AuthErrorCode.VERIFICATION_TOKEN_CONSUMED]: 410,
  [AuthErrorCode.EMAIL_ALREADY_VERIFIED]: 409,
  [AuthErrorCode.EMAIL_NOT_VERIFIED]: 403,
  // Same status taxonomy for password reset — public endpoint,
  // token-mismatch is 400, consumption/expiry is 410.
  // Invalid current password on change-password is 400 (not 401) so
  // clients do not auto-logout on a mistyped current password.
  [AuthErrorCode.INVALID_CURRENT_PASSWORD]: 400,
  [AuthErrorCode.INVALID_RESET_TOKEN]: 400,
  [AuthErrorCode.RESET_TOKEN_EXPIRED]: 410,
  [AuthErrorCode.RESET_TOKEN_CONSUMED]: 410,
};

/**
 * Predictable business error for the auth module. Always carries both
 * a stable code and a safe-for-users message; never leaks internal
 * information (e.g. whether an email exists).
 */
export class AuthException extends HttpException {
  constructor(code: AuthErrorCode, message: string) {
    super({ code, message }, STATUS_BY_CODE[code]);
  }
}
