import { z } from 'zod';
import { emailSchema, otpCodeSchema, phoneSchema } from './auth.js';
import { mediaSchema } from './shops.js';

/**
 * The user's profile (U-18, U-20): details, contact changes by OTP, saved
 * locations, followed shops, notification setting and account deletion.
 */

export const MAX_SAVED_LOCATIONS = 10;

export const profileSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  phone: z.string().nullable(),
  phoneVerified: z.boolean(),
  email: z.string().nullable(),
  emailVerified: z.boolean(),
  role: z.string(),
  /** New offers and coupons from followed shops (bell and push). */
  notifyOffers: z.boolean(),
  hasGoogle: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type Profile = z.infer<typeof profileSchema>;

export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    notifyOffers: z.boolean().optional(),
  })
  .refine((u) => u.name !== undefined || u.notifyOffers !== undefined, {
    message: 'Nothing to change',
  });
export type UpdateProfileInput = z.input<typeof updateProfileSchema>;

// ─── Add or change phone / email (OTP to the new contact) ───────────

const phoneContact = z.object({ channel: z.literal('whatsapp'), phone: phoneSchema });
const emailContact = z.object({ channel: z.literal('email'), email: emailSchema });

export const contactSendSchema = z.discriminatedUnion('channel', [phoneContact, emailContact]);
export type ContactSendInput = z.input<typeof contactSendSchema>;

export const contactVerifySchema = z.discriminatedUnion('channel', [
  phoneContact.extend({ code: otpCodeSchema }),
  emailContact.extend({ code: otpCodeSchema }),
]);
export type ContactVerifyInput = z.input<typeof contactVerifySchema>;

// ─── Saved locations (U-02, U-18) ───────────────────────────────────

export const savedLocationInputSchema = z.object({
  /** "Home", "Work", "Mom's place"… */
  label: z.string().trim().min(1).max(30),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  /** Filled from the pin in the browser; the user can edit it. Needed for delivery. */
  line: z.string().trim().max(200).nullish(),
  landmark: z.string().trim().max(100).nullish(),
  /** Locality, e.g. "Kakkanad". */
  area: z.string().trim().max(80).nullish(),
  pincode: z
    .string()
    .trim()
    .regex(/^[1-9]\d{5}$/, 'Enter a 6-digit PIN code')
    .nullish(),
  isDefault: z.boolean().default(false),
});
export type SavedLocationInput = z.input<typeof savedLocationInputSchema>;

export const savedLocationSchema = z.object({
  id: z.string(),
  label: z.string(),
  lat: z.number(),
  lng: z.number(),
  line: z.string().nullable(),
  landmark: z.string().nullable(),
  area: z.string().nullable(),
  pincode: z.string().nullable(),
  isDefault: z.boolean(),
});
export type SavedLocation = z.infer<typeof savedLocationSchema>;

export const savedLocationListSchema = z.object({ locations: z.array(savedLocationSchema) });
export type SavedLocationList = z.infer<typeof savedLocationListSchema>;

// ─── Follows (U-12) ─────────────────────────────────────────────────

export const followStateSchema = z.object({
  following: z.boolean(),
  muted: z.boolean(),
  followerCount: z.number().int(),
});
export type FollowState = z.infer<typeof followStateSchema>;

export const muteFollowSchema = z.object({ muted: z.boolean() });

export const followedShopSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  logo: mediaSchema.nullable(),
  /** False while the shop is paused or suspended: it stays in the list but can't be opened. */
  isLive: z.boolean(),
  muted: z.boolean(),
  followedAt: z.iso.datetime(),
});
export const followingListSchema = z.object({ shops: z.array(followedShopSchema) });
export type FollowingList = z.infer<typeof followingListSchema>;

// ─── Account deletion (U-20, DPDP Act 2023) ─────────────────────────

/**
 * What the user types before deleting (decided 19 Dec 2026): "delete" and the
 * account's name, or its phone or email when it has no name. Checked by the
 * server on both steps; the screen shows the same text.
 */
export function deleteConfirmText(account: {
  name: string | null;
  phone: string | null;
  email: string | null;
}): string {
  const who = account.name?.trim() || account.phone || account.email || '';
  return `delete ${who}`.trim();
}

/** Typed text matches when equal ignoring case and extra spaces. */
export function deleteConfirmMatches(typed: string, expected: string): boolean {
  const norm = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase();
  return norm(typed) === norm(expected);
}

const deleteConfirmField = z.string().trim().min(1, 'Type the words shown to confirm').max(200);

/** Which of the user's own contacts gets the confirmation code. */
export const deleteAccountSendSchema = z.object({
  channel: z.enum(['whatsapp', 'email']),
  confirm: deleteConfirmField,
});
export const deleteAccountSchema = z.object({
  channel: z.enum(['whatsapp', 'email']),
  code: otpCodeSchema,
  confirm: deleteConfirmField,
});
