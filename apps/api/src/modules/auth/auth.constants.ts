/** Auth limits. OTP rules come from CLAUDE.md rule 12. */
export const OTP = {
  LENGTH: 6,
  TTL_SECONDS: 5 * 60,
  /** Max sends per phone/email per window. */
  SENDS_PER_IDENTIFIER: 3,
  SEND_WINDOW_SECONDS: 10 * 60,
  /** Wrong codes allowed before the code is discarded. */
  MAX_VERIFY_ATTEMPTS: 5,
  /** Max sends per phone/email per day (WhatsApp cost; on top of the 10-minute limit). */
  SENDS_PER_DAY: 10,
  DAY_SECONDS: 24 * 60 * 60,
  /**
   * Wrong codes per phone/email across all codes and purposes in FAIL_WINDOW_SECONDS
   * (counted from the first one). At this number OTP locks for that phone/email
   * until the window ends; a correct code clears the count. The window is short
   * (1 hour) so a stranger who only knows a phone number can't keep the owner
   * locked out; guessing is still capped by 10 sends x 5 tries a day.
   */
  MAX_FAILED_PER_CONTACT: 10,
  FAIL_WINDOW_SECONDS: 60 * 60,
  /** Wait before each resend: after the 1st code 30 s, then 1, 2 and 5 minutes. */
  RESEND_WAIT_SECONDS: [30, 60, 120, 300],
} as const;

/**
 * Per-IP limits. Generous because Indian mobile carriers put many users
 * behind one IP (CGNAT); they stop code pumping and brute force, not people.
 * Each also counts the whole IPv6 /48 (`perNetwork`, audit SEC-2).
 */
export const IP_LIMITS = {
  OTP_SEND: { limit: 20, windowSeconds: 10 * 60, perNetwork: true },
  /** Public code checks count only wrong codes (`limitFailuresPerIp`); admin login counts every try. */
  OTP_VERIFY: { limit: 60, windowSeconds: 10 * 60, perNetwork: true },
  ADMIN_LOGIN: { limit: 20, windowSeconds: 10 * 60, perNetwork: true },
  STAFF_LOGIN: { limit: 30, windowSeconds: 10 * 60, perNetwork: true },
} as const;

/**
 * Public code sends past IP_LIMITS.OTP_SEND aren't refused outright: each
 * needs the "confirm you're human" check (Turnstile), up to this many times
 * the limit more (OtpSendGate, audit SEC-2). So a college Wi-Fi or a busy
 * carrier network keeps logging in while scripts stop.
 */
export const OTP_SEND_HUMAN_FACTOR = 10;

/**
 * Admin password limits (audit S2), counted in Valkey by the typed email, so
 * an unknown email gets exactly the same answers as an admin's.
 * - 5 wrong passwords per email and IP lock that IP out of that email for
 *   15 minutes; the real admin elsewhere is not affected.
 * - The email itself never locks, so nobody can lock an admin out, even from
 *   many places. Instead, after 10 wrong passwords from all IPs together in
 *   an hour, every login for that email must pass Cloudflare Turnstile first
 *   (CAPTCHA_REQUIRED), which stops scripted guessing.
 * Each count runs from its first wrong try.
 */
export const ADMIN_LOCKOUT = {
  MAX_FAILED_PER_IP: 5,
  LOCK_SECONDS: 15 * 60,
  CAPTCHA_AFTER_FAILED: 10,
  CAPTCHA_WINDOW_SECONDS: 60 * 60,
} as const;

/**
 * Staff logins (S-18). Login IDs are easy to guess, so a stranger must not be
 * able to lock a staff member out: wrong passwords are counted per login ID
 * and IP together (10 lock that IP for 15 minutes). The login ID itself locks
 * only at a much higher count from all IPs together (a spread-out attack).
 */
export const STAFF_LOCKOUT = {
  MAX_FAILED_PER_IP: 10,
  MAX_FAILED_PASSWORDS: 100,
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
  /** Staff logins (S-18); separate so the person's own customer login stays open. */
  STAFF_REFRESH: 'adsapp_staff_rt',
  /** Admin panel; separate name so both apps can be open in one browser. */
  ADMIN_REFRESH: 'adsapp_admin_rt',
} as const;
