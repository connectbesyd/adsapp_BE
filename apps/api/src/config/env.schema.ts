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
    PORT: z.coerce.number().int().positive().default(4001),
    CORS_ORIGINS: csv('http://localhost:3100,http://localhost:3101'),
    /**
     * Which of the allowed origins are the admin panel: only they may call
     * /admin/* and /auth/admin/*, and they may call nothing else (SEC-9).
     * Empty: the origin of ADMIN_APP_URL.
     */
    ADMIN_ORIGINS: csv(),
    /** Show /docs (Swagger). Unset: on in development and test, off in staging and production. */
    DOCS_ENABLED: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    LOG_LEVEL: z.enum(['error', 'warn', 'log', 'debug', 'verbose']).default('log'),
    /**
     * Reverse-proxy hops the API trusts for the client IP: 1 behind Caddy, which
     * passes Cloudflare's visitor IP (infra/deploy/Caddyfile). 0 = the socket address.
     */
    TRUST_PROXY: z.coerce.number().int().nonnegative().default(0),

    DATABASE_URL: z.url(),
    /** Connections per process (API and worker each have their own pool). */
    DB_POOL_MAX: z.coerce.number().int().positive().default(10),
    /** Fail a request that waited this long for a free connection, instead of hanging (P3). */
    DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
    /** Postgres cancels any single statement that runs longer than this. */
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
    REDIS_URL: z.url(),
    /**
     * Valkey for the browse cache only (audit P1/N3): its own instance with
     * `maxmemory` + `allkeys-lru`, so cache can never crowd out OTPs, rate
     * limits or queues on REDIS_URL (`noeviction`). Unset: uses REDIS_URL.
     */
    REDIS_CACHE_URL: z.url().optional(),
    /** Public /browse/* requests per IP (IPv6 per /64) per minute. */
    BROWSE_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(120),
    /** Of those, text searches (`q`, not cached) per IP per minute. */
    BROWSE_SEARCH_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(30),
    /**
     * Shared with the web app's server (its own SSR_BROWSE_KEY). Server-rendered
     * shop, offer, event and video pages all reach the API from the web
     * container's one IP; a request carrying this key in `x-adsapp-ssr-key`
     * skips the per-IP browse limit and counts against
     * BROWSE_SSR_LIMIT_PER_MINUTE for the whole platform instead. Unset: no
     * exception, every request is limited per IP. At least 32 characters.
     */
    SSR_BROWSE_KEY: z.string().min(32).optional(),
    /** Server-rendered page requests (with SSR_BROWSE_KEY) per minute, all together. */
    BROWSE_SSR_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(3000),
    /**
     * Every per-IP limit (browse, OTP, logins) is this many times higher for an
     * IPv4 address, which many users share behind carrier-grade NAT in India;
     * IPv6 (per /64) keeps the base limit. 1 = no difference.
     */
    IPV4_SHARED_FACTOR: z.coerce.number().int().min(1).max(100).default(5),
    /**
     * Sensitive per-IP limits (OTP, logins) also count the whole IPv6 /48 at
     * this many times the limit (audit SEC-2): a free IPv6 tunnel gives one
     * person 65,536 /64s. Generous because a mobile carrier can put thousands
     * of phones in one /48. A warning is logged when a /48 reaches a limit;
     * raise this if those turn out to be real users.
     */
    IPV6_NETWORK_FACTOR: z.coerce.number().int().min(1).max(1000).default(50),
    /**
     * Most analytics events kept waiting for the worker in the main Valkey
     * (`events:buffer`, ~150 bytes each; 10 lakh ≈ 150 MB). Past it the oldest
     * are dropped and Discord is told, so a stopped worker can never fill the
     * `noeviction` instance that OTP, rate limits and queues need (audit LIM-6).
     */
    EVENT_BUFFER_MAX: z.coerce.number().int().min(10_000).default(1_000_000),

    /**
     * Worker only: which queues this worker process runs (`worker-queues.ts`).
     * `all` (default), a list (`media`), or `all` minus some (`all,-media`), so
     * photo processing or push can run on their own containers and scale apart
     * (audit LIM-8, LIM-17). Every queue must be run by some worker.
     */
    WORKER_QUEUES: z.string().default('all'),
    /** Images resized at once per worker process (`media` queue; ~1 per CPU, LIM-8). */
    MEDIA_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(2),
    /** Notification jobs (fan-out, push batches) at once per worker process (LIM-17). */
    NOTIFY_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
    /** Parallel requests to FCM inside one push job (LIM-17). */
    PUSH_PARALLEL: z.coerce.number().int().min(1).max(200).default(20),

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

    /**
     * Testing only (refused in production): these phone numbers get OTP_TEST_CODE
     * instead of a random code, so testers can log in without a WhatsApp message.
     */
    OTP_TEST_PHONES: csv().pipe(z.array(phoneSchema)),
    OTP_TEST_CODE: otpCodeSchema.default('123456'),

    JWT_ACCESS_SECRET: secret,
    /** HMAC key for refresh-token hashes in the sessions table. */
    JWT_REFRESH_SECRET: secret,
    /** HMAC key for OTP hashes in Valkey. */
    OTP_SECRET: secret,
    /**
     * HMAC key for creator-code phone hashes (CR-08: one sign-up bonus per phone
     * number, kept after account deletion). Never change it once codes are live.
     */
    PHONE_HASH_SECRET: secret,
    JWT_ACCESS_TTL: duration.default(15 * 60),
    /** End-user/owner refresh cookie lifetime; each refresh starts a new one. */
    JWT_REFRESH_TTL: duration.default(30 * 86400),
    /** Admin sessions end after this long without a refresh (A-01: 30 minutes). */
    ADMIN_IDLE_TIMEOUT: duration.default(60 * 60),

    /** Admin panel base URL, for invite and password-reset links (A-02). */
    ADMIN_APP_URL: z.url().default('http://localhost:3101'),
    /** Web app base URL, for push notification links and invoice emails. */
    WEB_APP_URL: z.url().default('http://localhost:3100'),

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

    /**
     * WhatsApp order alerts to shops (S-25) and every phone OTP (there is no
     * SMS) through Meta's WhatsApp Cloud API. Off: nothing is sent; outside
     * production messages and codes are written to the log instead, so the
     * flow can be tried locally; in production phone codes are refused (email
     * OTP still works).
     */
    WHATSAPP_ENABLED: bool,
    /** The business phone number's id in Meta (WhatsApp Manager → API setup). */
    WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
    /** A permanent system-user token with whatsapp_business_messaging. A secret. */
    WHATSAPP_ACCESS_TOKEN: z.string().optional(),
    /** The Meta app secret: webhook signatures (X-Hub-Signature-256). A secret. */
    WHATSAPP_APP_SECRET: z.string().optional(),
    /** Any random string; typed into the Meta webhook setup too. */
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: z.string().optional(),
    /** Graph API base URL with version. Change only to point tests at a mock (refused in production). */
    WHATSAPP_API_URL: z.url().default('https://graph.facebook.com/v23.0'),
    /** Approved template names and their language. */
    WHATSAPP_ORDER_TEMPLATE: z.string().min(1).default('shop_new_order'),
    WHATSAPP_CODE_TEMPLATE: z.string().min(1).default('adsapp_verification_code'),
    WHATSAPP_TEMPLATE_LANGUAGE: z.string().min(2).default('en'),
    /** Order alerts per India day. At 80% the team is alerted; past it sending stops. */
    WHATSAPP_DAILY_LIMIT: z.coerce.number().int().positive().default(5000),
    /** Phone OTP codes per India day, apart from alerts. At 80% the team is alerted; past it phone codes stop (email still works). */
    WHATSAPP_CODE_DAILY_LIMIT: z.coerce.number().int().positive().default(2000),

    FCM_PROJECT_ID: z.string().optional(),
    FCM_CLIENT_EMAIL: z.string().optional(),
    FCM_PRIVATE_KEY: z.string().optional(),

    /**
     * OAuth client IDs whose Google ID tokens are accepted ("Continue with Google").
     * Comma-separated; empty disables Google sign-in.
     */
    GOOGLE_CLIENT_IDS: csv(),
    GOOGLE_MAPS_SERVER_KEY: z.string().optional(),
    /**
     * Cloudflare Turnstile for the admin login (audit S2): shown once an email
     * has many wrong passwords. Both or neither; required in production.
     * Development can use Cloudflare's always-pass test keys (.env.example).
     */
    TURNSTILE_SITE_KEY: z.string().optional(),
    TURNSTILE_SECRET_KEY: z.string().optional(),
    SENTRY_DSN: z.string().optional(),
    /** Discord channel webhook for alerts that need a human (WhatsApp ceilings). It is a secret. */
    DISCORD_ALERT_WEBHOOK_URL: z
      .url()
      .refine((v) => /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\//.test(v), {
        message: 'Use a Discord webhook URL (https://discord.com/api/webhooks/…)',
      })
      .optional(),
  })
  .superRefine((env, ctx) => {
    // Razorpay and FCM are all-or-nothing: a half-set group is a mistake, not "off".
    const groups = {
      RAZORPAY: ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'],
      FCM: ['FCM_PROJECT_ID', 'FCM_CLIENT_EMAIL', 'FCM_PRIVATE_KEY'],
      TURNSTILE: ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY'],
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
    if (env.WHATSAPP_ENABLED) {
      for (const key of [
        'WHATSAPP_PHONE_NUMBER_ID',
        'WHATSAPP_ACCESS_TOKEN',
        'WHATSAPP_APP_SECRET',
        'WHATSAPP_WEBHOOK_VERIFY_TOKEN',
      ] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'Needed when WHATSAPP_ENABLED=true',
          });
        }
      }
    }
    if (
      env.NODE_ENV === 'production' &&
      !env.WHATSAPP_API_URL.startsWith('https://graph.facebook.com/')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['WHATSAPP_API_URL'],
        message: 'Production must use the real WhatsApp Cloud API',
      });
    }
    if (env.NODE_ENV === 'production' && env.RAZORPAY_API_URL !== 'https://api.razorpay.com/v1') {
      ctx.addIssue({
        code: 'custom',
        path: ['RAZORPAY_API_URL'],
        message: 'Production must use the real Razorpay API',
      });
    }
    if (env.NODE_ENV === 'production' && !env.TURNSTILE_SECRET_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['TURNSTILE_SECRET_KEY'],
        message:
          'Production needs Turnstile for the admin login (TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY)',
      });
    }
    if (
      env.NODE_ENV === 'production' &&
      env.TURNSTILE_SECRET_KEY?.startsWith('1x0000000000000000000000000000000')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['TURNSTILE_SECRET_KEY'],
        message: "Cloudflare's always-pass test key is not allowed in production",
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
      for (const key of [
        'JWT_ACCESS_SECRET',
        'JWT_REFRESH_SECRET',
        'OTP_SECRET',
        'PHONE_HASH_SECRET',
      ] as const) {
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
