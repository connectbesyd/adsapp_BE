/**
 * Machine-readable error codes returned by the API as `{ code, message, details? }`.
 * Web and admin apps map these codes to user-facing text.
 * Add codes here as domain modules are built.
 */
export const ErrorCode = {
  // Generic
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  /** details: { retryAfter: seconds } */
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL: 'INTERNAL',

  // Auth — tokens and sessions
  /** Access token expired: call POST /auth/refresh (or /auth/admin/refresh) and retry once. */
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  /** Refresh cookie missing, expired or revoked: show the login screen. */
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  ACCOUNT_BLOCKED: 'ACCOUNT_BLOCKED',

  // Auth — OTP
  /** No active code for this phone/email (expired, used, or never sent). */
  OTP_EXPIRED: 'OTP_EXPIRED',
  /** details: { attemptsLeft } */
  OTP_INVALID: 'OTP_INVALID',
  /** Too many wrong codes; the code is discarded and a new one must be requested. */
  OTP_TOO_MANY_ATTEMPTS: 'OTP_TOO_MANY_ATTEMPTS',
  /** SMS OTP is not available yet (DLT pending); use email OTP. */
  SMS_UNAVAILABLE: 'SMS_UNAVAILABLE',

  // Auth — Google sign-in
  /** Google sign-in is not configured on this server (GOOGLE_CLIENT_IDS unset). */
  GOOGLE_UNAVAILABLE: 'GOOGLE_UNAVAILABLE',
  /** The Google ID token is invalid, expired or for another app: sign in with Google again. */
  GOOGLE_TOKEN_INVALID: 'GOOGLE_TOKEN_INVALID',

  // Auth — owner sign-up (S-01)
  /** Phone or email already belongs to a shop owner or admin: show "Log in instead". */
  ALREADY_REGISTERED: 'ALREADY_REGISTERED',
  /** Email (or Google account) is linked to a different Adsapp account. */
  EMAIL_IN_USE: 'EMAIL_IN_USE',
  /** The sign-up token expired or is invalid: restart from the phone step. */
  SIGNUP_EXPIRED: 'SIGNUP_EXPIRED',

  /** A shop owner or staff account tried "Continue with Google": log in with phone or email OTP. */
  OTP_LOGIN_REQUIRED: 'OTP_LOGIN_REQUIRED',

  // Shop dashboard access
  /** An owner without a shop yet called a shop route: open the shop wizard. */
  SHOP_NOT_SET_UP: 'SHOP_NOT_SET_UP',
  /** The staff login is paused because the shop's plan has no staff logins (S-18). */
  STAFF_DISABLED: 'STAFF_DISABLED',

  // Shops (S-02, S-03)
  /** The owner already has a shop (one shop per owner in the MVP). */
  SHOP_ALREADY_EXISTS: 'SHOP_ALREADY_EXISTS',
  /** The map pin is outside every active service area. */
  OUTSIDE_SERVICE_AREA: 'OUTSIDE_SERVICE_AREA',
  /** details: { missing: string[] } — wizard fields still needed before publishing. */
  SHOP_INCOMPLETE: 'SHOP_INCOMPLETE',
  /** Publish was called on a shop that is not in `setting_up`. details: { status } */
  SHOP_ALREADY_PUBLISHED: 'SHOP_ALREADY_PUBLISHED',
  /** The shop is suspended: only support can restore it. */
  SHOP_SUSPENDED: 'SHOP_SUSPENDED',
  /** The category does not exist or is inactive. */
  CATEGORY_INVALID: 'CATEGORY_INVALID',
  /** An uploaded file key does not belong to this shop or this field. details: { field } */
  MEDIA_INVALID: 'MEDIA_INVALID',

  // Plans (rule 4)
  /** details: { resource, limit, plan } — show the upgrade prompt. */
  PLAN_LIMIT_REACHED: 'PLAN_LIMIT_REACHED',

  // Staff (S-18)
  /** The phone/email belongs to an owner, admin or another shop's staff. */
  STAFF_NOT_ELIGIBLE: 'STAFF_NOT_ELIGIBLE',

  // Auth — admin (A-01)
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  /** details: { retryAfter: seconds } */
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  /** An admin account tried the end-user OTP login; use the admin panel. */
  ADMIN_LOGIN_REQUIRED: 'ADMIN_LOGIN_REQUIRED',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Body of every error response. */
export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}
