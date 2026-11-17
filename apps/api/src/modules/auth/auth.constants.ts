/** Auth limits. OTP rules come from CLAUDE.md rule 12 / PRD §13 (MSG91 row). */
export const OTP = {
  LENGTH: 6,
  TTL_SECONDS: 5 * 60,
  /** Max sends per phone/email per window. */
  SENDS_PER_IDENTIFIER: 3,
  SEND_WINDOW_SECONDS: 10 * 60,
  /** Wrong codes allowed before the code is discarded. */
  MAX_VERIFY_ATTEMPTS: 5,
} as const;

/**
 * Per-IP limits. Generous because Indian mobile carriers put many users
 * behind one IP (CGNAT); they stop SMS pumping and brute force, not people.
 */
export const IP_LIMITS = {
  OTP_SEND: { limit: 20, windowSeconds: 10 * 60 },
  OTP_VERIFY: { limit: 60, windowSeconds: 10 * 60 },
  ADMIN_LOGIN: { limit: 20, windowSeconds: 10 * 60 },
} as const;

export const ADMIN_LOCKOUT = {
  MAX_FAILED_PASSWORDS: 5,
  LOCK_SECONDS: 15 * 60,
} as const;

/** Owner sign-up: time allowed between phone verification and email verification. */
export const SIGNUP_TOKEN_TTL_SECONDS = 30 * 60;

/** Admin login: time allowed between the password step and the OTP step (= OTP TTL). */
export const ADMIN_CHALLENGE_TTL_SECONDS = OTP.TTL_SECONDS;

/**
 * A refresh token that was rotated less than this long ago may be used again
 * (two tabs refreshing at once) without being treated as theft.
 */
export const REFRESH_REUSE_GRACE_MS = 15_000;

export const COOKIES = {
  /** End users and shop owners (web app). */
  USER_REFRESH: 'adsapp_rt',
  /** Admin panel; separate name so both apps can be open in one browser. */
  ADMIN_REFRESH: 'adsapp_admin_rt',
} as const;
