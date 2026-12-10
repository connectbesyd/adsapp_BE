import { z } from 'zod';
import { UserRole } from './enums.js';

/**
 * Auth request/response schemas (U-11, S-01, A-01). The API validates with
 * these; the web and admin apps can reuse them for form validation.
 */

/**
 * Indian mobile number, normalised to E.164 (`+919876543210`).
 * Accepts spaces/dashes and a `+91`, `91` or `0` prefix.
 */
export const phoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, '').replace(/^(?:\+?91|0)(?=\d{10}$)/, ''))
  .pipe(z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number'))
  .transform((v) => `+91${v}`);

/** Email address, trimmed and lower-cased. */
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const otpCodeSchema = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

/** Shown as "By continuing you agree to the Terms and Privacy Policy" (U-20). */
const consent = z.literal(true, 'Consent to the Terms and Privacy Policy is required');

// ─── End-user OTP login (U-11) ──────────────────────────────────────

/** Phone codes go by WhatsApp (authentication template); there is no SMS. */
const phoneTarget = z.object({ channel: z.literal('whatsapp'), phone: phoneSchema });
const emailTarget = z.object({ channel: z.literal('email'), email: emailSchema });

/** Cloudflare Turnstile token; needed only after CAPTCHA_REQUIRED (audit SEC-2). */
const captcha = { captchaToken: z.string().min(1).max(2048).optional() };

export const otpSendSchema = z.discriminatedUnion('channel', [
  phoneTarget.extend(captcha),
  emailTarget.extend(captcha),
]);
export type OtpSendInput = z.input<typeof otpSendSchema>;

export const otpVerifySchema = z.discriminatedUnion('channel', [
  phoneTarget.extend({ code: otpCodeSchema, consent }),
  emailTarget.extend({ code: otpCodeSchema, consent }),
]);
export type OtpVerifyInput = z.input<typeof otpVerifySchema>;

export const otpSentSchema = z.object({
  /** Seconds until the code expires. */
  expiresIn: z.number().int(),
  /** Seconds before "Resend code" may be used (grows with each resend). */
  resendIn: z.number().int(),
});
export type OtpSent = z.infer<typeof otpSentSchema>;

// ─── Google sign-in (end users only; shop accounts use OTP) ─────────

/** The `credential` (ID token) from Google Identity Services' "Continue with Google". */
const googleIdToken = z.string().min(20).max(4096);

export const googleLoginSchema = z.object({ idToken: googleIdToken, consent });
export type GoogleLoginInput = z.input<typeof googleLoginSchema>;

// ─── Shop owner sign-up (S-01): phone OTP, then email OTP ───────────

export const ownerSignupPhoneSchema = z.object({ phone: phoneSchema, ...captcha });
export const ownerSignupPhoneVerifySchema = z.object({ phone: phoneSchema, code: otpCodeSchema });
export const ownerSignupEmailSchema = z.object({
  signupToken: z.string().min(1),
  email: emailSchema,
  ...captcha,
});
export const ownerSignupEmailVerifySchema = z.object({
  signupToken: z.string().min(1),
  email: emailSchema,
  code: otpCodeSchema,
  consent,
});

export const ownerSignupPhoneVerifiedSchema = z.object({
  /** Pass to the email steps. Valid for `expiresIn` seconds. */
  signupToken: z.string(),
  expiresIn: z.number().int(),
});
export type OwnerSignupPhoneVerified = z.infer<typeof ownerSignupPhoneVerifiedSchema>;

// ─── Admin login (A-01): email + password, then email OTP ───────────

export const adminLoginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(256),
  /** Cloudflare Turnstile token; needed only after CAPTCHA_REQUIRED. */
  captchaToken: z.string().min(1).max(2048).optional(),
});
export const adminLoginVerifySchema = z.object({
  challengeId: z.string().min(1),
  code: otpCodeSchema,
});

export const adminChallengeSchema = z.object({
  /** Pass to POST /auth/admin/login/verify with the emailed code. */
  challengeId: z.string(),
  expiresIn: z.number().int(),
  /** Seconds before logging in again sends a new code. */
  resendIn: z.number().int(),
});
export type AdminChallenge = z.infer<typeof adminChallengeSchema>;

// ─── Staff login (S-18): login ID + password made by the shop owner ─

export const STAFF_PASSWORD_MIN_LENGTH = 8;

const staffNewPassword = z
  .string()
  .min(STAFF_PASSWORD_MIN_LENGTH, `Use at least ${STAFF_PASSWORD_MIN_LENGTH} characters`)
  .max(256);

/**
 * POST /auth/staff/login. A temporary password (new login or owner reset)
 * answers PASSWORD_CHANGE_REQUIRED: send the same body again with
 * `newPassword` and `consent`.
 */
export const staffLoginSchema = z
  .object({
    loginId: z.string().trim().toLowerCase().min(1).max(100),
    password: z.string().min(1).max(256),
    newPassword: staffNewPassword.optional(),
    consent: consent.optional(),
  })
  .refine((b) => b.newPassword === undefined || b.consent === true, {
    message: 'Consent to the Terms and Privacy Policy is required',
    path: ['consent'],
  });
export type StaffLoginInput = z.input<typeof staffLoginSchema>;

/** POST /auth/staff/password: the logged-in staff member changes their password. */
export const staffChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: staffNewPassword,
});
export type StaffChangePasswordInput = z.input<typeof staffChangePasswordSchema>;

// ─── Responses ──────────────────────────────────────────────────────

export const authUserSchema = z.object({
  id: z.string(),
  role: z.enum(UserRole),
  name: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
});
export type AuthUser = z.infer<typeof authUserSchema>;

/**
 * Returned by every login/refresh endpoint. The refresh token is set as an
 * httpOnly cookie and never appears in the body.
 */
export const authResultSchema = z.object({
  accessToken: z.string(),
  /** Seconds until the access token expires. */
  expiresIn: z.number().int(),
  user: authUserSchema,
  /** True when this login created the account. */
  isNewUser: z.boolean(),
});
export type AuthResult = z.infer<typeof authResultSchema>;
