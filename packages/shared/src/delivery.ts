import { z } from 'zod';
import { SHOP_LIMITS, type ShopTimings } from './shops.js';
import { indiaClock, isOpenAt } from './time.js';

/**
 * Home delivery (the only way to order). The settings open only after the
 * shop buys the Delivery add-on; without it they are kept but paused.
 */

/** Up to ₹1,00,000. */
const paise = z.number().int().nonnegative().max(10_000_000);
const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Use 24-hour HH:MM');
const minutes = z.number().int().min(5).max(600);

/** When delivery orders are taken each day, e.g. 10:00–20:00 (India time). */
export const deliveryHoursSchema = z
  .object({ open: hhmm, close: hhmm })
  .refine((h) => h.open < h.close, { message: 'Closing time must be after opening time' });
export type DeliveryHours = z.infer<typeof deliveryHoursSchema>;

/** Body of PUT /shop/delivery (needs an active Delivery add-on). */
export const shopDeliverySchema = z
  .object({
    /** Take delivery orders now. Off = paused, settings kept. */
    enabled: z.boolean(),
    /** How far the shop delivers, 500 m – 30 km. */
    radiusM: z.number().int().min(500).max(SHOP_LIMITS.MAX_DELIVERY_RADIUS_M),
    fee: paise.default(0),
    minOrderValue: paise.nullish(),
    /** Free delivery for orders at or above this amount. */
    freeDeliveryAbove: paise.nullish(),
    /** Time to deliver, e.g. 30–45 minutes. */
    timeMinMinutes: minutes,
    timeMaxMinutes: minutes,
    /** Null = the shop's opening hours. */
    hours: deliveryHoursSchema.nullish(),
  })
  .refine((d) => d.timeMaxMinutes >= d.timeMinMinutes, {
    message: 'The longest time must be at least the shortest',
    path: ['timeMaxMinutes'],
  });
export type ShopDeliveryInput = z.input<typeof shopDeliverySchema>;

const settingsFields = {
  radiusM: z.number().int().nullable(),
  fee: z.number().int().nullable(),
  minOrderValue: z.number().int().nullable(),
  freeDeliveryAbove: z.number().int().nullable(),
  timeMinMinutes: z.number().int().nullable(),
  timeMaxMinutes: z.number().int().nullable(),
  hours: deliveryHoursSchema.nullable(),
};

/** GET /shop/delivery: the add-on status, and the settings once it is bought. */
export const deliverySettingsSchema = z.object({
  addon: z.object({
    /** Bought and not expired: the settings can be edited. */
    active: z.boolean(),
    activeUntil: z.iso.datetime().nullable(),
    /** The shop's plan can buy it (not on Free). */
    availableOnPlan: z.boolean(),
  }),
  /** The owner's switch. */
  enabled: z.boolean(),
  /** Customers can order now: add-on active and delivery switched on. */
  live: z.boolean(),
  ...settingsFields,
});
export type DeliverySettings = z.infer<typeof deliverySettingsSchema>;

/** Delivery details on the public shop page (only while delivery is live). */
export const publicDeliverySchema = z.object({
  radiusM: z.number().int(),
  fee: z.number().int(),
  minOrderValue: z.number().int().nullable(),
  freeDeliveryAbove: z.number().int().nullable(),
  timeMinMinutes: z.number().int().nullable(),
  timeMaxMinutes: z.number().int().nullable(),
  hours: deliveryHoursSchema.nullable(),
  /** The shop is open and inside its delivery hours right now. */
  deliversNow: z.boolean(),
});
export type PublicDelivery = z.infer<typeof publicDeliverySchema>;

/** The shop is open and, if it set delivery hours, inside them (India time). */
export function isDeliveringAt(
  timings: ShopTimings | null,
  hours: DeliveryHours | null,
  at: Date = new Date(),
): boolean {
  if (!isOpenAt(timings, at)) return false;
  if (!hours) return true;
  const { minutes } = indiaClock(at);
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  return minutes >= toMin(hours.open) && minutes < toMin(hours.close);
}
