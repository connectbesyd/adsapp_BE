import { z } from 'zod';
import { otpCodeSchema, phoneSchema } from './auth.js';
import { indiaDate } from './time.js';

/**
 * WhatsApp order alerts (S-25, decided 6 Dec 2026). When a customer orders,
 * the shop gets a WhatsApp message with the whole order from Adsapp's
 * WhatsApp Business number. One message = one credit:
 *  - packages with Delivery include `whatsappCreditsMonthly` credits each
 *    India calendar month (super admin sets it per package); unused ones lapse;
 *  - the owner buys more in packs (Razorpay one-time payment, GST invoice);
 *    bought credits never expire. Package credits are used first.
 * With no credits left the order still goes through (push and the dashboard
 * as always); only the WhatsApp message is skipped. A message WhatsApp can't
 * deliver gives its credit back. Customers' order updates are not paid
 * messages: the shop sends those itself.
 */
export const WHATSAPP = {
  /** The owner is told when credits left drop to this, and again at 0. */
  LOW_BALANCE: 20,
  /** Longest pieces of an order alert (WhatsApp caps a message at 1,024 characters). */
  MAX_ITEMS_TEXT: 400,
  MAX_ADDRESS_TEXT: 200,
  MAX_NOTE_TEXT: 150,
  MAX_NAME_TEXT: 60,
  /** Credit history page size. */
  HISTORY_PAGE: 30,
  /** Biggest single admin adjustment. */
  MAX_ADJUSTMENT: 100_000,
} as const;

/** India month of an instant, e.g. "2026-12" (the package allowance resets each month). */
export function indiaMonth(at: Date = new Date()): string {
  return indiaDate(at).slice(0, 7);
}

/** Package credits left this month. */
export function planCreditsLeft(
  allowance: number,
  planMonth: string | null,
  planUsed: number,
  now: Date = new Date(),
): number {
  const used = planMonth === indiaMonth(now) ? planUsed : 0;
  return Math.max(0, allowance - used);
}

/** Why alerts aren't going out, or null when they are. */
export const whatsappPausedReason = z.enum([
  /** WhatsApp isn't set up on the platform yet. */
  'unavailable',
  /** The owner switched alerts off. */
  'off',
  /** No verified alert number. */
  'no_number',
  /** No credits left. */
  'no_credits',
]);

export const whatsappCreditsSchema = z.object({
  /** This month's package allowance (0 without Delivery). */
  planAllowance: z.number().int(),
  planUsed: z.number().int(),
  planLeft: z.number().int(),
  /** Bought credits (never expire). */
  paid: z.number().int(),
  /** planLeft + paid. */
  total: z.number().int(),
  /** India month the package credits are for, "2026-12". */
  month: z.string(),
});
export type WhatsappCredits = z.infer<typeof whatsappCreditsSchema>;

/** GET /shop/whatsapp: the owner's WhatsApp alerts card. */
export const shopWhatsappSchema = z.object({
  /** WhatsApp is set up on the platform (false: alerts can't be switched on yet). */
  available: z.boolean(),
  enabled: z.boolean(),
  /** The verified number alerts go to, E.164. */
  alertNumber: z.string().nullable(),
  verifiedAt: z.iso.datetime().nullable(),
  /** The shop's public WhatsApp number, offered as the alert number. */
  suggestedNumber: z.string().nullable(),
  /** The shop's package includes Delivery (alerts are for orders). */
  deliveryActive: z.boolean(),
  credits: whatsappCreditsSchema,
  /** Null when alerts go out. */
  pausedReason: whatsappPausedReason.nullable(),
});
export type ShopWhatsapp = z.infer<typeof shopWhatsappSchema>;

/** PUT /shop/whatsapp. Switching on needs a verified number. */
export const updateShopWhatsappSchema = z.object({ enabled: z.boolean() });
export type UpdateShopWhatsappInput = z.input<typeof updateShopWhatsappSchema>;

/** POST /shop/whatsapp/number: a code goes to this number on WhatsApp. */
export const whatsappNumberSchema = z.object({ phone: phoneSchema });
export type WhatsappNumberInput = z.input<typeof whatsappNumberSchema>;

/** POST /shop/whatsapp/number/verify: the number becomes the alert number. */
export const verifyWhatsappNumberSchema = z.object({ phone: phoneSchema, code: otpCodeSchema });
export type VerifyWhatsappNumberInput = z.input<typeof verifyWhatsappNumberSchema>;

// ─── Credit packs ─────────────────────────────────────────────────────

export const whatsappPackCodeSchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9_]{1,39}$/, 'Use lower-case letters, digits and _');

export const whatsappPackSchema = z.object({
  code: z.string(),
  name: z.string(),
  credits: z.number().int(),
  /** Excl. GST (paise). */
  price: z.number().int(),
  /** What the owner pays, incl. GST (paise). */
  priceWithGst: z.number().int(),
  /** False while it has no price, is switched off, or online payment is off. */
  buyable: z.boolean(),
});
export type WhatsappPack = z.infer<typeof whatsappPackSchema>;

export const whatsappPackListSchema = z.object({ packs: z.array(whatsappPackSchema) });
export type WhatsappPackList = z.infer<typeof whatsappPackListSchema>;

/** POST /shop/whatsapp/recharge. */
export const whatsappRechargeSchema = z.object({ pack: whatsappPackCodeSchema });
export type WhatsappRechargeInput = z.input<typeof whatsappRechargeSchema>;

/** Open Razorpay Checkout with these (a one-time order). */
export const whatsappCheckoutSchema = z.object({
  paymentId: z.string(),
  /** Pass as `order_id` to Razorpay Checkout. */
  razorpayOrderId: z.string(),
  keyId: z.string(),
  /** Incl. GST (paise). */
  amount: z.number().int(),
  currency: z.literal('INR'),
  description: z.string(),
  credits: z.number().int(),
});
export type WhatsappCheckout = z.infer<typeof whatsappCheckoutSchema>;

/** POST /shop/whatsapp/recharge/verify: the three values Checkout returns. */
export const verifyWhatsappRechargeSchema = z.object({
  razorpayOrderId: z.string().trim().min(1).max(64),
  razorpayPaymentId: z.string().trim().min(1).max(64),
  razorpaySignature: z.string().trim().min(1).max(256),
});
export type VerifyWhatsappRechargeInput = z.input<typeof verifyWhatsappRechargeSchema>;

// ─── Credit history ───────────────────────────────────────────────────

export const whatsappCreditEntrySchema = z.object({
  id: z.string(),
  kind: z.enum(['recharge', 'message', 'refund', 'adjustment']),
  source: z.enum(['plan', 'paid']),
  /** +n added, -1 one alert. */
  credits: z.number().int(),
  paidBalanceAfter: z.number().int(),
  orderId: z.string().nullable(),
  /** The order's number, e.g. 10234, for message and refund rows. */
  orderNumber: z.string().nullable(),
  paymentId: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type WhatsappCreditEntry = z.infer<typeof whatsappCreditEntrySchema>;

export const whatsappHistoryQuerySchema = z.object({
  cursor: z.uuid().optional(),
});

export const whatsappHistorySchema = z.object({
  items: z.array(whatsappCreditEntrySchema),
  nextCursor: z.string().nullable(),
});
export type WhatsappHistory = z.infer<typeof whatsappHistorySchema>;

/** An alert's state, shown on the shop's order page. */
export const whatsappAlertStatusSchema = z.enum([
  'queued',
  'sent',
  'delivered',
  'read',
  'failed',
  'skipped',
]);

// ─── Admin (A-09) ─────────────────────────────────────────────────────

export const adminWhatsappPackSchema = whatsappPackSchema.extend({
  id: z.string(),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
  updatedAt: z.iso.datetime(),
});
export type AdminWhatsappPack = z.infer<typeof adminWhatsappPackSchema>;

export const adminWhatsappPackListSchema = z.object({ packs: z.array(adminWhatsappPackSchema) });

const packFields = {
  name: z.string().trim().min(1).max(60),
  credits: z.number().int().min(1).max(1_000_000),
  /** Excl. GST (paise); 0 = not on sale. */
  price: z.number().int().nonnegative().max(100_000_000),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(0).max(100),
};

/** POST /admin/whatsapp/packs (super admin). */
export const createWhatsappPackSchema = z.object({
  code: whatsappPackCodeSchema,
  ...packFields,
  isActive: packFields.isActive.default(true),
  sortOrder: packFields.sortOrder.default(0),
});
export type CreateWhatsappPackInput = z.input<typeof createWhatsappPackSchema>;

/** PATCH /admin/whatsapp/packs/:code (super admin). Credits bought earlier don't change. */
export const updateWhatsappPackSchema = z
  .object(packFields)
  .partial()
  .refine((p) => Object.keys(p).length > 0, { message: 'Nothing to change' });
export type UpdateWhatsappPackInput = z.input<typeof updateWhatsappPackSchema>;

/** GET /admin/shops/:id/whatsapp. Support sees the number masked. */
export const adminShopWhatsappSchema = z.object({
  enabled: z.boolean(),
  alertNumber: z.string().nullable(),
  verifiedAt: z.iso.datetime().nullable(),
  credits: whatsappCreditsSchema,
  history: z.array(whatsappCreditEntrySchema),
});
export type AdminShopWhatsapp = z.infer<typeof adminShopWhatsappSchema>;

/** POST /admin/shops/:id/whatsapp/adjust (super admin): + adds, − takes bought credits. */
export const adjustWhatsappCreditsSchema = z.object({
  credits: z
    .number()
    .int()
    .min(-WHATSAPP.MAX_ADJUSTMENT)
    .max(WHATSAPP.MAX_ADJUSTMENT)
    .refine((n) => n !== 0, 'Enter a number other than 0'),
  reason: z.string().trim().min(3).max(300),
});
export type AdjustWhatsappCreditsInput = z.input<typeof adjustWhatsappCreditsSchema>;
