import { z } from 'zod';

/**
 * The in-app bell (U-13) and browser push (FCM). Every notification is a row
 * in the bell; push is sent too when the browser allowed it. Followers get a
 * notification when a followed shop publishes an offer or coupon (S-10);
 * customers get order updates, shops get new orders, everyone gets ticket
 * replies and report outcomes.
 */

export const NotificationType = {
  NEW_OFFER: 'new_offer',
  NEW_COUPON: 'new_coupon',
  ORDER_UPDATE: 'order_update',
  NEW_ORDER: 'new_order',
  SHOP_STATUS: 'shop_status',
  REPORT_OUTCOME: 'report_outcome',
  TICKET_REPLY: 'ticket_reply',
  /** Your event went live, was refunded, paused, restored or removed (U-31, A-11b). */
  EVENT_UPDATE: 'event_update',
  /** To the shop's owner and staff: someone booked a token. */
  NEW_APPOINTMENT: 'new_appointment',
  /** To the customer: approved, rejected, cancelled, the day alert. */
  APPOINTMENT_UPDATE: 'appointment_update',
  /** Your video was hidden, restored or removed (A-11a). */
  VIDEO_UPDATE: 'video_update',
  /** Creator application decided, creator status changed (CR-15, CR-16). */
  CREATOR_UPDATE: 'creator_update',
  /** Your banner was approved, rejected, paused, restored or removed (A-11c). */
  BANNER_UPDATE: 'banner_update',
  /** Coins added or taken back (CR-07, CR-17). */
  COINS_UPDATE: 'coins_update',
  SYSTEM: 'system',
} as const;
export type NotificationType = (typeof NotificationType)[keyof typeof NotificationType];

export const NOTIFICATION_PAGE_SIZE = { DEFAULT: 30, MAX: 100 } as const;

export const notificationSchema = z.object({
  id: z.string(),
  type: z.enum(NotificationType),
  title: z.string(),
  body: z.string(),
  /** Where tapping goes, e.g. /s/<slug>/offers/<id> or /orders/<id>. */
  link: z.string().nullable(),
  shopId: z.string().nullable(),
  offerId: z.string().nullable(),
  orderId: z.string().nullable(),
  read: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type AppNotification = z.infer<typeof notificationSchema>;

export const notificationQuerySchema = z.object({
  unreadOnly: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** `nextCursor` of the previous page. */
  cursor: z.uuid().optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(NOTIFICATION_PAGE_SIZE.MAX)
    .default(NOTIFICATION_PAGE_SIZE.DEFAULT),
});
export type NotificationQuery = z.input<typeof notificationQuerySchema>;

export const notificationPageSchema = z.object({
  notifications: z.array(notificationSchema),
  /** For the badge on the bell. */
  unreadCount: z.number().int(),
  nextCursor: z.string().nullable(),
});
export type NotificationPage = z.infer<typeof notificationPageSchema>;

export const unreadCountSchema = z.object({ unreadCount: z.number().int() });
export type UnreadCount = z.infer<typeof unreadCountSchema>;

/** Mark some (ids) or every notification (all: true) as read. */
export const markReadSchema = z
  .object({
    ids: z.array(z.uuid()).min(1).max(100).optional(),
    all: z.boolean().optional(),
  })
  .refine((m) => (m.ids !== undefined) !== (m.all === true), {
    message: 'Send either ids or all: true',
  });
export type MarkReadInput = z.input<typeof markReadSchema>;

/** The browser's FCM registration token (after the user allowed notifications). */
export const pushTokenSchema = z.object({
  token: z.string().trim().min(20).max(4096),
  /** e.g. "Chrome on Android"; shown nowhere, helps support. */
  device: z.string().trim().max(60).nullish(),
});
export type PushTokenInput = z.input<typeof pushTokenSchema>;

export const removePushTokenSchema = z.object({ token: z.string().trim().min(20).max(4096) });
export type RemovePushTokenInput = z.input<typeof removePushTokenSchema>;
