import { z } from 'zod';
import { COUPON_DESIGNS, OfferKind } from './catalog.js';
import { mediaSchema, shopTimingsSchema } from './shops.js';

/**
 * Coupons from the customer's side (U-14, U-15) and the shop's Redeem space
 * (S-13). A claim has a short code typed at the counter and a longer token in
 * its QR; either redeems it, once, at the shop that issued it.
 */

/** Letters and digits that can't be confused when read aloud (no 0/O, 1/I/L). */
export const COUPON_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const COUPON_CODE_LENGTH = 8;

/** "ab-c 12xy" → "ABC12XY": how typed codes are compared. */
export function normalizeCouponCode(code: string): string {
  return code.replace(/[\s-]/g, '').toUpperCase();
}

export const ClaimStatus = {
  /** Claimed, not used yet, not expired. */
  ACTIVE: 'active',
  REDEEMED: 'redeemed',
  EXPIRED: 'expired',
} as const;
export type ClaimStatus = (typeof ClaimStatus)[keyof typeof ClaimStatus];

/** A coupon in the customer's wallet (also the response of a claim). */
export const walletCouponSchema = z.object({
  claimId: z.string(),
  /** Short code to read out at the counter. */
  code: z.string(),
  /** Put this in the QR code the shop scans. */
  qrToken: z.string(),
  status: z.enum(ClaimStatus),
  claimedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  redeemedAt: z.iso.datetime().nullable(),
  offer: z.object({
    id: z.string(),
    /** `coupon` = from a coupon-only post (no poster; the app draws the card). */
    kind: z.enum(OfferKind),
    /** The coupon card template the owner picked. */
    couponDesign: z.enum(COUPON_DESIGNS),
    title: z.string(),
    discountLabel: z.string(),
    terms: z.string().nullable(),
    poster: mediaSchema.nullable(),
  }),
  shop: z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    logo: mediaSchema.nullable(),
    addressLine: z.string().nullable(),
    /** For the distance on the card (U-15). */
    location: z.object({ lat: z.number(), lng: z.number() }).nullable(),
    timings: shopTimingsSchema.nullable(),
    isOpenNow: z.boolean(),
    whatsapp: z.string().nullable(),
  }),
});
export type WalletCoupon = z.infer<typeof walletCouponSchema>;

export const walletQuerySchema = z.object({
  status: z.enum(ClaimStatus).default('active'),
});

export const walletSchema = z.object({ coupons: z.array(walletCouponSchema) });
export type Wallet = z.infer<typeof walletSchema>;

// ─── Redeem space (S-13) ────────────────────────────────────────────

/** The typed short code, or the token read from the QR. */
export const redeemCodeSchema = z.object({ code: z.string().trim().min(6).max(64) });
export type RedeemCodeInput = z.input<typeof redeemCodeSchema>;

/** Shown before the one-tap confirm. */
export const redeemPreviewSchema = z.object({
  claimId: z.string(),
  code: z.string(),
  status: z.enum(ClaimStatus),
  /** Only the first name, for privacy (rule 13). */
  customerFirstName: z.string().nullable(),
  offer: z.object({
    id: z.string(),
    title: z.string(),
    discountLabel: z.string(),
    terms: z.string().nullable(),
  }),
  expiresAt: z.iso.datetime(),
  redeemedAt: z.iso.datetime().nullable(),
});
export type RedeemPreview = z.infer<typeof redeemPreviewSchema>;

export const redemptionSchema = z.object({
  claimId: z.string(),
  code: z.string(),
  customerFirstName: z.string().nullable(),
  offerTitle: z.string(),
  discountLabel: z.string(),
  redeemedAt: z.iso.datetime(),
  /** Owner or staff member who confirmed it. */
  redeemedBy: z.string().nullable(),
});
export type Redemption = z.infer<typeof redemptionSchema>;

export const recentRedemptionsSchema = z.object({
  redemptions: z.array(redemptionSchema),
  /** Every redemption at this shop since India midnight, not just the last 20 listed. */
  todayCount: z.number().int().min(0),
});
export type RecentRedemptions = z.infer<typeof recentRedemptionsSchema>;
