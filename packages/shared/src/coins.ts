import { z } from 'zod';

/**
 * Creator codes at sign-up and the coins wallet (CR-07 – CR-09, CR-17).
 * A new end-user account enters a creator code once, within
 * `codeSignupWindowDays` of signing up. The coins (`coinsPerSignup`) and the
 * creator's point are added only once the account has a phone verified by
 * WhatsApp code; each phone number gets the bonus once, ever. Coins can't be bought,
 * sold, transferred or cashed out; `coinValuePaise` is what one coin is worth
 * (10 coins = ₹1 → 10 paise).
 */

export const CODE_ENTRY_LIMIT = { WRONG_PER_HOUR: 10 } as const;

/** POST /me/creator-code. Case, spaces and hyphens don't matter. */
export const creatorCodeInputSchema = z.object({
  code: z.string().trim().min(4).max(24),
});
export type CreatorCodeInput = z.input<typeof creatorCodeInputSchema>;

export const creatorCodeResultSchema = z.object({
  /** credited = coins added now; waiting_for_phone = added once a phone is verified. */
  status: z.enum(['credited', 'waiting_for_phone']),
  coins: z.number().int(),
  creatorName: z.string(),
});
export type CreatorCodeResult = z.infer<typeof creatorCodeResultSchema>;

/** GET /c/:code: the sign-up landing page. */
export const codeLandingSchema = z.object({
  valid: z.boolean(),
  /** The code as the creator shares it; null when not valid. */
  code: z.string().nullable(),
  creatorName: z.string().nullable(),
  coins: z.number().int(),
});
export type CodeLanding = z.infer<typeof codeLandingSchema>;

/** Shown until the account verifies a phone: "Add your phone number to get your 10 coins". */
export const creatorBonusPendingSchema = z.object({
  creatorName: z.string(),
  coins: z.number().int(),
});

/** GET /me/creator-code: whether the account may still enter one, and a waiting bonus. */
export const myCreatorCodeSchema = z.object({
  canEnterCreatorCode: z.boolean(),
  /** Last day to enter one; null when it can't. */
  enterBy: z.iso.datetime().nullable(),
  creatorBonusPending: creatorBonusPendingSchema.nullable(),
});
export type MyCreatorCode = z.infer<typeof myCreatorCodeSchema>;

export const coinHistoryQuerySchema = z.object({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const coinTransactionSchema = z.object({
  id: z.string(),
  /** + added, − taken back or spent. */
  amount: z.number().int(),
  reason: z.enum(['signup_bonus', 'voided', 'admin_adjustment']),
  /** e.g. "Sign-up bonus from ADHI". */
  description: z.string(),
  balanceAfter: z.number().int(),
  createdAt: z.iso.datetime(),
});
export type CoinTransaction = z.infer<typeof coinTransactionSchema>;

/** GET /me/coins. */
export const coinsPageSchema = z.object({
  balance: z.number().int(),
  /** What the balance is worth, paise. */
  valuePaise: z.number().int(),
  /** Paise per coin (10 coins = ₹1 → 10). */
  coinValuePaise: z.number().int(),
  creatorBonusPending: creatorBonusPendingSchema.nullable(),
  history: z.array(coinTransactionSchema),
  nextCursor: z.string().nullable(),
});
export type CoinsPage = z.infer<typeof coinsPageSchema>;

// ─── Admin (CR-06, CR-17) ───────────────────────────────────────────

export const codeSignupStatus = z.enum(['waiting_for_phone', 'credited', 'refused', 'voided']);

export const adminSignupQuerySchema = z.object({
  status: codeSignupStatus.optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const adminSignupSchema = z.object({
  id: z.string(),
  user: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  /** phone, email or google: how the account signed up. */
  signedUpWith: z.enum(['phone', 'email', 'google']).nullable(),
  ip: z.string().nullable(),
  status: codeSignupStatus,
  coins: z.number().int(),
  createdAt: z.iso.datetime(),
  creditedAt: z.iso.datetime().nullable(),
  voidReason: z.string().nullable(),
});
export type AdminSignup = z.infer<typeof adminSignupSchema>;

export const adminSignupPageSchema = z.object({
  items: z.array(adminSignupSchema),
  nextCursor: z.string().nullable(),
});
export type AdminSignupPage = z.infer<typeof adminSignupPageSchema>;

/** POST /admin/creator-codes/:id/signups/void: chosen sign-ups, or all in a period. */
export const voidSignupsSchema = z
  .object({
    ids: z.array(z.uuid()).min(1).max(500).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    reason: z.string().trim().min(3).max(300),
  })
  .refine((v) => !!v.ids !== !!(v.from && v.to), {
    message: 'Pick sign-ups, or a period with from and to',
    path: ['ids'],
  });
export type VoidSignupsInput = z.input<typeof voidSignupsSchema>;

export const voidSignupsResultSchema = z.object({
  voided: z.number().int(),
  coinsTakenBack: z.number().int(),
});
export type VoidSignupsResult = z.infer<typeof voidSignupsResultSchema>;

/** Coins users hold (admin overview, CR-17). */
export const coinsHeldSchema = z.object({
  coins: z.number().int(),
  valuePaise: z.number().int(),
  holders: z.number().int(),
});
export type CoinsHeld = z.infer<typeof coinsHeldSchema>;
