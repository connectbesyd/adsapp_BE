/**
 * Machine-readable error codes returned by the API as `{ code, message, details? }`.
 * Web and admin apps map these codes to user-facing text.
 * Add codes here as domain modules are built.
 */
export const ErrorCode = {
  // Generic
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  /** details: { retryAfter: seconds } */
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL: 'INTERNAL',

  // Auth — tokens and sessions
  /** Access token expired: call POST /auth/refresh (or /auth/admin/refresh) and retry once. */
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  /** Refresh cookie missing, expired or revoked: show the login screen. */
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  ACCOUNT_BLOCKED: 'ACCOUNT_BLOCKED',

  // Auth — OTP
  /** No active code for this phone/email (expired, used, or never sent). */
  OTP_EXPIRED: 'OTP_EXPIRED',
  /** details: { attemptsLeft } */
  OTP_INVALID: 'OTP_INVALID',
  /** Too many wrong codes; the code is discarded and a new one must be requested. */
  OTP_TOO_MANY_ATTEMPTS: 'OTP_TOO_MANY_ATTEMPTS',
  /**
   * Too many wrong codes for this phone/email across all codes (10 in 24 hours):
   * no codes are sent or checked until it ends. details: { retryAfter } (seconds).
   * Suggest the other channel (email/phone) where the screen has one.
   */
  OTP_LOCKED: 'OTP_LOCKED',

  // Auth — Google sign-in
  /** Google sign-in is not configured on this server (GOOGLE_CLIENT_IDS unset). */
  GOOGLE_UNAVAILABLE: 'GOOGLE_UNAVAILABLE',
  /** The Google ID token is invalid, expired or for another app: sign in with Google again. */
  GOOGLE_TOKEN_INVALID: 'GOOGLE_TOKEN_INVALID',

  // Auth — owner sign-up (S-01)
  /** Phone or email already belongs to a shop owner or admin: show "Log in instead". */
  ALREADY_REGISTERED: 'ALREADY_REGISTERED',
  /** Email (or Google account) is linked to a different Adsapp account. */
  EMAIL_IN_USE: 'EMAIL_IN_USE',
  /** The sign-up token expired or is invalid: restart from the phone step. */
  SIGNUP_EXPIRED: 'SIGNUP_EXPIRED',

  /** A shop owner or staff account tried "Continue with Google": log in with phone or email OTP. */
  OTP_LOGIN_REQUIRED: 'OTP_LOGIN_REQUIRED',

  // Shop dashboard access
  /** An owner without a shop yet called a shop route: open the shop wizard. */
  SHOP_NOT_SET_UP: 'SHOP_NOT_SET_UP',
  /** The staff login is paused because the shop's plan has no staff logins (S-18). */
  STAFF_DISABLED: 'STAFF_DISABLED',

  // Shops (S-02, S-03)
  /** The owner already has a shop (one shop per owner in the MVP). */
  SHOP_ALREADY_EXISTS: 'SHOP_ALREADY_EXISTS',
  /** The map pin is outside every active service area. */
  OUTSIDE_SERVICE_AREA: 'OUTSIDE_SERVICE_AREA',
  /** details: { missing: string[] } — wizard fields still needed before publishing. */
  SHOP_INCOMPLETE: 'SHOP_INCOMPLETE',
  /** Publish was called on a shop that is not in `setting_up`. details: { status } */
  SHOP_ALREADY_PUBLISHED: 'SHOP_ALREADY_PUBLISHED',
  /** The shop is suspended: only support can restore it. */
  SHOP_SUSPENDED: 'SHOP_SUSPENDED',
  /** The category does not exist or is inactive. */
  CATEGORY_INVALID: 'CATEGORY_INVALID',
  /**
   * An uploaded file key does not belong to this shop or this field, the file
   * is missing, or it is not a usable image. details: { field?, reason? } with
   * reason missing | not_image | too_small | too_large.
   */
  MEDIA_INVALID: 'MEDIA_INVALID',
  /** The photo couldn't be prepared in time (the image worker is busy or down): try again. */
  MEDIA_NOT_READY: 'MEDIA_NOT_READY',

  // Plans (rule 4)
  /** details: { resource, limit, plan } — show the upgrade prompt. */
  PLAN_LIMIT_REACHED: 'PLAN_LIMIT_REACHED',

  // Catalogue: items, offers, coupons (S-06 – S-09, S-13, U-14)
  /**
   * Store items are only for shops that take orders (home delivery, with a package
   * that includes Delivery): details { reason: 'addon' | 'delivery_off' }. addon =
   * choose a package with Delivery; delivery_off = switch delivery on.
   */
  ITEMS_NEED_ORDERS: 'ITEMS_NEED_ORDERS',
  /**
   * The shop has as many items as it may: the package's `maxItems`, or the
   * `maxItemsPerShop` setting when that is lower. details { limit, count, by: 'package' | 'platform' }
   * (audit LIM-15).
   */
  ITEMS_LIMIT_REACHED: 'ITEMS_LIMIT_REACHED',
  /** The offer or coupon can't change now: details { reason } (e.g. a coupon was claimed). */
  OFFER_LOCKED: 'OFFER_LOCKED',
  /** This status change isn't allowed (e.g. publishing an ended offer). details: { status } */
  OFFER_STATE_INVALID: 'OFFER_STATE_INVALID',
  /** This banner change isn't allowed now (e.g. editing a removed banner). details: { status } */
  BANNER_STATE_INVALID: 'BANNER_STATE_INVALID',
  /** An offer needs at least one photo (S-08): on create, on every edit and before publishing. */
  OFFER_IMAGE_REQUIRED: 'OFFER_IMAGE_REQUIRED',
  /** A coupon-only post can't be published without a coupon that is switched on and not expired. */
  COUPON_REQUIRED: 'COUPON_REQUIRED',
  /** An event needs 1 to 3 photos (U-31). */
  EVENT_IMAGE_REQUIRED: 'EVENT_IMAGE_REQUIRED',
  /** The event is paid for: its date, time and place can't change (U-32). details: { fields } */
  EVENT_LOCKED: 'EVENT_LOCKED',
  /** Not allowed in the event's state (e.g. paying for a live event, editing a removed one). details: { state } */
  EVENT_STATE_INVALID: 'EVENT_STATE_INVALID',
  /** The event's dates don't fit: it must end in the future and at most N days after posting. details: { maxDays } */
  EVENT_DATES_INVALID: 'EVENT_DATES_INVALID',
  /** A manager stopped this account from posting events (A-11b). */
  EVENT_POSTING_BLOCKED: 'EVENT_POSTING_BLOCKED',
  /** A manager removed this coupon or item (A-11): the shop can't switch it on or show it again. */
  CONTENT_REMOVED: 'CONTENT_REMOVED',
  /** The coupon can't be claimed now: offer not live, coupon off or expired, or shop not live. */
  COUPON_UNAVAILABLE: 'COUPON_UNAVAILABLE',
  /** Every coupon has been claimed. */
  COUPON_SOLD_OUT: 'COUPON_SOLD_OUT',
  /** The user already has this coupon (one per user). */
  ALREADY_CLAIMED: 'ALREADY_CLAIMED',
  /** Shop owners and staff can't claim their own shop's coupons. */
  OWN_SHOP_COUPON: 'OWN_SHOP_COUPON',
  /** Redeem: the code was already used. details: { redeemedAt } */
  ALREADY_REDEEMED: 'ALREADY_REDEEMED',
  /** Redeem: no such code at this shop. */
  NOT_YOUR_COUPON: 'NOT_YOUR_COUPON',
  /** Redeem: the coupon expired before it was used. */
  COUPON_EXPIRED: 'COUPON_EXPIRED',

  /** Delivery settings open only after buying the Delivery add-on. details: { availableOnPlan } */
  DELIVERY_ADDON_REQUIRED: 'DELIVERY_ADDON_REQUIRED',

  // Profile (U-18, U-20)
  /** The phone number belongs to another Adsapp account. */
  PHONE_IN_USE: 'PHONE_IN_USE',
  /** Saved locations are full (10). */
  LOCATION_LIMIT_REACHED: 'LOCATION_LIMIT_REACHED',
  /** Saved offers or saved shops are full (U-39); details `{ kind: 'offer' | 'shop', limit }`. */
  SAVE_LIMIT_REACHED: 'SAVE_LIMIT_REACHED',
  /** A shop owner can't delete the account while the shop exists: contact support. */
  ACCOUNT_DELETE_BLOCKED: 'ACCOUNT_DELETE_BLOCKED',
  /** The account has no phone (or email) to send the code to. */
  CONTACT_MISSING: 'CONTACT_MISSING',

  // Staff (S-18)
  /** The owner picked a username already used by another staff login of the shop. */
  STAFF_USERNAME_TAKEN: 'STAFF_USERNAME_TAKEN',
  /** Staff login with a temporary password: send it again with `newPassword` and `consent`. */
  PASSWORD_CHANGE_REQUIRED: 'PASSWORD_CHANGE_REQUIRED',

  // Auth — admin (A-01) and staff (S-18) passwords
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  /** details: { retryAfter: seconds } */
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  /** An admin account tried the end-user OTP login; use the admin panel. */
  ADMIN_LOGIN_REQUIRED: 'ADMIN_LOGIN_REQUIRED',

  // Admin accounts (A-02)
  /** The caller's role can't create or manage this role (only roles below their own). */
  ROLE_NOT_ALLOWED: 'ROLE_NOT_ALLOWED',
  /** The invite or password-reset link is expired, already used or replaced by a newer one. */
  SETUP_LINK_INVALID: 'SETUP_LINK_INVALID',

  // Billing (S-04, A-06, A-07, A-09)
  /** Online payment isn't set up yet (Razorpay): ask support to activate the plan. */
  PAYMENTS_UNAVAILABLE: 'PAYMENTS_UNAVAILABLE',
  /** The Razorpay payment signature didn't match: the payment can't be trusted. */
  PAYMENT_INVALID: 'PAYMENT_INVALID',
  /** The shop already has this plan or the Delivery add-on. details: { kind } */
  ALREADY_SUBSCRIBED: 'ALREADY_SUBSCRIBED',
  /** The plan can't be bought now: Free, switched off, or no price set yet. */
  PLAN_UNAVAILABLE: 'PLAN_UNAVAILABLE',
  /** Old Delivery add-on only (no longer sold): Delivery now comes in packages. */
  ADDON_NEEDS_PLAN: 'ADDON_NEEDS_PLAN',
  /** Nothing to cancel, extend or refund. */
  NO_SUBSCRIPTION: 'NO_SUBSCRIPTION',
  /** A checkout for this shop is being opened right now (double click); try again in a moment. */
  CHECKOUT_IN_PROGRESS: 'CHECKOUT_IN_PROGRESS',
  /**
   * The shop's earlier checkout was paid after all, so that package is now
   * active; no new checkout was opened. details: { package }
   */
  CHECKOUT_ALREADY_PAID: 'CHECKOUT_ALREADY_PAID',
  /** Refund amount is more than what is left of the payment, or the payment isn't paid. */
  REFUND_INVALID: 'REFUND_INVALID',

  // Orders (U-16, U-17, S-11, S-12)
  /**
   * The shop doesn't take delivery orders now. details { reason: 'addon' |
   * 'delivery_off' | 'shop_not_live' }.
   */
  ORDERS_UNAVAILABLE: 'ORDERS_UNAVAILABLE',
  /** Outside the shop's delivery hours (or the shop is closed). */
  NOT_DELIVERING_NOW: 'NOT_DELIVERING_NOW',
  /** The address is farther than the shop delivers. details: { distanceM, radiusM } */
  OUTSIDE_DELIVERY_AREA: 'OUTSIDE_DELIVERY_AREA',
  /** details: { minOrderValue, subtotal } (paise) */
  BELOW_MIN_ORDER: 'BELOW_MIN_ORDER',
  /** The total is above ORDER_LIMITS.MAX_TOTAL. details: { maxTotal, total } (paise) */
  ORDER_TOO_LARGE: 'ORDER_TOO_LARGE',
  /**
   * The shop has taken its package's orders for this India month
   * (`maxOrdersMonthly`). details: { limit }
   */
  SHOP_ORDER_LIMIT: 'SHOP_ORDER_LIMIT',
  /**
   * Some items are hidden, out of stock or not from this shop, or the size picked
   * is gone, out of stock or missing (items with sizes need one).
   * details: { itemIds, lines: [{ itemId, variantId }] }
   */
  ITEM_UNAVAILABLE: 'ITEM_UNAVAILABLE',
  /** Prices changed since the cart was shown. details: { subtotal, deliveryFee, total } */
  PRICE_CHANGED: 'PRICE_CHANGED',
  /** The saved location needs an address line and area before delivery. details: { missing } */
  ADDRESS_INCOMPLETE: 'ADDRESS_INCOMPLETE',
  /**
   * Ordering, booking an appointment and posting or paying for an event need
   * a phone number verified with a WhatsApp code. Ask for it with
   * POST /me/contact/otp + /me/contact/verify (channel `whatsapp`), then retry.
   */
  PHONE_NOT_VERIFIED: 'PHONE_NOT_VERIFIED',
  /** Owners and staff can't order from their own shop. */
  OWN_SHOP_ORDER: 'OWN_SHOP_ORDER',
  /** That status change isn't allowed. details: { status, allowed } */
  ORDER_STATE_INVALID: 'ORDER_STATE_INVALID',

  // Appointments (token system)
  /**
   * The shop isn't taking bookings. details: { reason: 'package' | 'off' |
   * 'no_sessions' | 'shop_not_live' } (package = its package has no Appointments).
   */
  APPOINTMENTS_UNAVAILABLE: 'APPOINTMENTS_UNAVAILABLE',
  /** Every token of the session is taken. details: { canAddExtra } (shop side only true). */
  SESSION_FULL: 'SESSION_FULL',
  /** No such session that day, it is closed or over, or the day is outside the booking window. details: { reason } */
  SESSION_UNAVAILABLE: 'SESSION_UNAVAILABLE',
  /** Too many active tokens at this shop that day. details: { limit } */
  APPOINTMENT_LIMIT: 'APPOINTMENT_LIMIT',
  /** That status change isn't allowed. details: { status, allowed } */
  APPOINTMENT_STATE_INVALID: 'APPOINTMENT_STATE_INVALID',
  /** Owners and staff can't book a token at their own shop. */
  OWN_SHOP_APPOINTMENT: 'OWN_SHOP_APPOINTMENT',
  /**
   * The queue (doctor, chair, bay) has upcoming tokens: close its days first.
   * details: { upcoming }
   */
  QUEUE_HAS_BOOKINGS: 'QUEUE_HAS_BOOKINGS',

  // Videos (U-24 – U-27, S-20, A-11a)
  /** Not a YouTube Shorts / watch / youtu.be link. */
  VIDEO_LINK_INVALID: 'VIDEO_LINK_INVALID',
  /** YouTube says the video is private, removed or can't be embedded. */
  VIDEO_UNAVAILABLE: 'VIDEO_UNAVAILABLE',
  /** This YouTube video is already on Adsapp. */
  VIDEO_ALREADY_POSTED: 'VIDEO_ALREADY_POSTED',
  /** A manager stopped this account from posting videos. */
  VIDEO_POSTING_BLOCKED: 'VIDEO_POSTING_BLOCKED',
  /** The video isn't from the creator's approved channel. details: { channel } */
  VIDEO_NOT_FROM_CHANNEL: 'VIDEO_NOT_FROM_CHANNEL',

  // Creator programme (CR-01 – CR-18)
  /** Only approved creators can do this (post reels, the dashboard, reel requests). */
  CREATOR_REQUIRED: 'CREATOR_REQUIRED',
  /** details: { minimum } */
  CREATOR_MIN_SUBSCRIBERS: 'CREATOR_MIN_SUBSCRIBERS',
  /** After a rejection. details: { reapplyAt } */
  CREATOR_REAPPLY_WAIT: 'CREATOR_REAPPLY_WAIT',
  CREATOR_BLOCKED: 'CREATOR_BLOCKED',
  /** An application is already waiting, or the user already is a creator. */
  CREATOR_APPLICATION_EXISTS: 'CREATOR_APPLICATION_EXISTS',
  /** The channel already belongs to another creator. */
  CHANNEL_ALREADY_CREATOR: 'CHANNEL_ALREADY_CREATOR',
  /** Unknown, switched-off or replaced code, or a revoked creator's. */
  CODE_INVALID: 'CODE_INVALID',
  /** The account (or its phone) already used a creator code. */
  CODE_ALREADY_USED: 'CODE_ALREADY_USED',
  /** Creator codes are only for new accounts (within the setting's days). */
  CODE_WINDOW_CLOSED: 'CODE_WINDOW_CLOSED',
  /** Too many wrong codes. details: { retryAfter } */
  CODE_ENTRY_LOCKED: 'CODE_ENTRY_LOCKED',
  /** details: { limit } */
  REEL_REQUEST_LIMIT: 'REEL_REQUEST_LIMIT',

  // Reports and moderation (U-20a, A-11, A-15)
  /** One report per user per shop every 30 days. details: { retryAfter } (seconds) */
  ALREADY_REPORTED: 'ALREADY_REPORTED',
  /** The user lost the report option after repeated dismissed reports. */
  REPORTING_DISABLED: 'REPORTING_DISABLED',
  /**
   * The "confirm you're human" check (Cloudflare Turnstile) must be passed
   * first: show the widget with `siteKey`, then send the same request again
   * with `captchaToken`. Admin login: this email has had many wrong
   * passwords. Code sends (/auth/otp/send, /auth/owner/signup/phone and
   * /email): this IP or network has sent many codes in the last 10 minutes
   * (audit SEC-2). Also when the token sent was missing, used or invalid.
   * details: { siteKey }
   */
  CAPTCHA_REQUIRED: 'CAPTCHA_REQUIRED',
  /** The approval request was already approved or rejected. details: { status } */
  APPROVAL_DECIDED: 'APPROVAL_DECIDED',
  /**
   * An extend or cancel request no longer fits: its subscription ended or the
   * shop got a newer one after the request. The request was closed (rejected
   * with this reason); nothing was changed. details: { reason }
   */
  SUBSCRIPTION_CHANGED: 'SUBSCRIPTION_CHANGED',

  // WhatsApp order alerts (S-25)
  /**
   * WhatsApp can't send right now: not set up yet, Meta is down, or today's
   * code ceiling was reached. For phone login codes, offer email instead.
   */
  WHATSAPP_UNAVAILABLE: 'WHATSAPP_UNAVAILABLE',
  /** Alerts can't be switched on before the alert number is verified with its WhatsApp code. */
  WHATSAPP_NUMBER_NOT_VERIFIED: 'WHATSAPP_NUMBER_NOT_VERIFIED',
  /** That credit pack isn't on sale (no price yet, or switched off). */
  WHATSAPP_PACK_UNAVAILABLE: 'WHATSAPP_PACK_UNAVAILABLE',
  /** A pack with that code already exists. */
  WHATSAPP_PACK_EXISTS: 'WHATSAPP_PACK_EXISTS',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Body of every error response. */
export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}
