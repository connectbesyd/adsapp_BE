import { otpCodeSchema, phoneSchema } from '@adsapp/shared';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

/** Comma-separated list: "a, b,c" → ["a", "b", "c"]. */
const csv = (fallback = '') =>
  z
    .string()
    .default(fallback)
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );

const UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86400 } as const;

/** "90s", "15m", "12h", "30d" → seconds. */
const duration = z
  .string()
  .regex(/^\d+[smhd]$/, 'Use a duration like 15m, 12h or 30d')
  .transform(
    (v) => Number(v.slice(0, -1)) * UNIT_SECONDS[v.slice(-1) as keyof typeof UNIT_SECONDS],
  );

/** HMAC/JWT secret. Production values must be long random strings. */
const secret = z.string().min(16);

/**
 * Every environment variable the API/worker reads. Keep in sync with .env.example.
 * Variables for features not built yet are optional; make them required when
 * the feature that needs them lands.
 */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    CORS_ORIGINS: csv('http://localhost:3000,http://localhost:3001'),
    /** Show /docs (Swagger). Unset: on in development and test, off in staging and production. */
    DOCS_ENABLED: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    LOG_LEVEL: z.enum(['error', 'warn', 'log', 'debug', 'verbose']).default('log'),
    /** Reverse-proxy hops in front of the API (Cloudflare + Caddy = 2). 0 = use the socket address. */
    TRUST_PROXY: z.coerce.number().int().nonnegative().default(0),

    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),

    /** S3 API endpoint the browser uploads to (pre-signed PUT), e.g. https://blr1.digitaloceanspaces.com. */
    S3_ENDPOINT: z.url(),
    S3_REGION: z.string().default('blr1'),
    S3_BUCKET: z.string().default('adsapp-media'),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(1),
    S3_FORCE_PATH_STYLE: bool,
    /** Public base URL of the bucket (Spaces CDN). Defaults to S3_ENDPOINT/S3_BUCKET. */
    MEDIA_CDN_URL: z.url().optional(),

    SMTP_HOST: z.string().min(1),
    SMTP_PORT: z.coerce.number().int().positive(),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    MAIL_FROM: z.string().min(1),

    SMS_ENABLED: bool,
    /**
     * Testing only (refused in production): these phone numbers get OTP_TEST_CODE
     * instead of a random code, so testers can log in without SMS.
     */
    OTP_TEST_PHONES: csv().pipe(z.array(phoneSchema)),
    OTP_TEST_CODE: otpCodeSchema.default('123456'),
    /** All SMS OTPs together per India day. At 80% the team is alerted; past 100% SMS stops (email still works). */
    SMS_DAILY_LIMIT: z.coerce.number().int().positive().default(2000),
    MSG91_AUTH_KEY: z.string().optional(),
    MSG91_SENDER_ID: z.string().optional(),
    MSG91_OTP_TEMPLATE_ID: z.string().optional(),

    JWT_ACCESS_SECRET: secret,
    /** HMAC key for refresh-token hashes in the sessions table. */
    JWT_REFRESH_SECRET: secret,
    /** HMAC key for OTP hashes in Valkey. */
    OTP_SECRET: secret,
    JWT_ACCESS_TTL: duration.default(15 * 60),
    /** End-user/owner refresh cookie lifetime; each refresh starts a new one. */
    JWT_REFRESH_TTL: duration.default(30 * 86400),
    /** Admin sessions end after this long without a refresh (A-01: 30 minutes). */
    ADMIN_IDLE_TIMEOUT: duration.default(30 * 60),

    /** Admin panel base URL, for invite and password-reset links (A-02). */
    ADMIN_APP_URL: z.url().default('http://localhost:3001'),
    /** Web app base URL, for push notification links and invoice emails. */
    WEB_APP_URL: z.url().default('http://localhost:3000'),

    /** Seller details printed on GST invoices (S-04). */
    INVOICE_SELLER_NAME: z.string().min(1).default('Adsapp'),
    INVOICE_SELLER_GSTIN: z.string().optional(),
    INVOICE_SELLER_ADDRESS: z.string().optional(),
    /** Seller's state: same state as the shop = CGST + SGST, else IGST. */
    INVOICE_SELLER_STATE: z.string().min(1).default('Kerala'),

    SHOP_GO_LIVE_DELAY_MINUTES: z.coerce.number().int().nonnegative().default(60),

    RAZORPAY_KEY_ID: z.string().optional(),
    RAZORPAY_KEY_SECRET: z.string().optional(),
    RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
    /** Razorpay REST base URL. Change only to point tests at a mock (refused in production). */
    RAZORPAY_API_URL: z.url().default('https://api.razorpay.com/v1'),

    FCM_PROJECT_ID: z.string().optional(),
    FCM_CLIENT_EMAIL: z.string().optional(),
    FCM_PRIVATE_KEY: z.string().optional(),

    /**
     * OAuth client IDs whose Google ID tokens are accepted ("Continue with Google").
     * Comma-separated; empty disables Google sign-in.
     */
    GOOGLE_CLIENT_IDS: csv(),
    GOOGLE_MAPS_SERVER_KEY: z.string().optional(),
    SENTRY_DSN: z.string().optional(),
    /** Discord channel webhook for alerts that need a human (SMS ceiling). It is a secret. */
    DISCORD_ALERT_WEBHOOK_URL: z
      .url()
      .refine((v) => /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\//.test(v), {
        message: 'Use a Discord webhook URL (https://discord.com/api/webhooks/…)',
      })
      .optional(),
  })
  .superRefine((env, ctx) => {
    if (env.SMS_ENABLED) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMS_ENABLED'],
        message: 'The MSG91 sender is not built yet; keep SMS_ENABLED=false until DLT approval',
      });
    }
    // Razorpay and FCM are all-or-nothing: a half-set group is a mistake, not "off".
    const groups = {
      RAZORPAY: ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'],
      FCM: ['FCM_PROJECT_ID', 'FCM_CLIENT_EMAIL', 'FCM_PRIVATE_KEY'],
    } as const;
    for (const [name, keys] of Object.entries(groups)) {
      const set = keys.filter((k) => env[k]);
      if (set.length > 0 && set.length < keys.length) {
        ctx.addIssue({
          code: 'custom',
          path: [keys.find((k) => !env[k])!],
          message: `Set all of ${keys.join(', ')} or none (${name} is off when none are set)`,
        });
      }
    }
    if (env.NODE_ENV === 'production' && env.RAZORPAY_API_URL !== 'https://api.razorpay.com/v1') {
      ctx.addIssue({
        code: 'custom',
        path: ['RAZORPAY_API_URL'],
        message: 'Production must use the real Razorpay API',
      });
    }
    if (env.NODE_ENV === 'production' && env.OTP_TEST_PHONES.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_TEST_PHONES'],
        message: 'Test phone numbers with a fixed OTP are not allowed in production',
      });
    }
    if (env.NODE_ENV === 'production') {
      for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'OTP_SECRET'] as const) {
        if (env[key].length < 32 || env[key].startsWith('change-me')) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'Use a random secret of 32+ characters',
          });
        }
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  // Treat empty strings ("KEY=") as unset so optional vars stay optional.
  const cleaned = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== ''));
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
