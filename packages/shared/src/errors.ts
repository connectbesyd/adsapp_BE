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
  /** SMS OTP is not available yet (DLT pending); use email OTP. */
  SMS_UNAVAILABLE: 'SMS_UNAVAILABLE',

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
  /** An uploaded file key does not belong to this shop or this field. details: { field } */
  MEDIA_INVALID: 'MEDIA_INVALID',

  // Plans (rule 4)
  /** details: { resource, limit, plan } — show the upgrade prompt. */
  PLAN_LIMIT_REACHED: 'PLAN_LIMIT_REACHED',

  // Catalogue: items, offers, coupons (S-06 – S-09, S-13, U-14)
  /**
   * Store items are only for shops that take orders (home delivery with the Delivery
   * add-on): details { reason: 'plan' | 'addon' | 'delivery_off' }. plan = the shop's
   * plan can't buy the add-on (an admin switched it off); addon = buy the Delivery
   * add-on; delivery_off = switch delivery on.
   */
  ITEMS_NEED_ORDERS: 'ITEMS_NEED_ORDERS',
  /** The offer or coupon can't change now: details { reason } (e.g. a coupon was claimed). */
  OFFER_LOCKED: 'OFFER_LOCKED',
  /** This status change isn't allowed (e.g. publishing an ended offer). details: { status } */
  OFFER_STATE_INVALID: 'OFFER_STATE_INVALID',
  /** An offer needs at least one photo (S-08): on create, on every edit and before publishing. */
  OFFER_IMAGE_REQUIRED: 'OFFER_IMAGE_REQUIRED',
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
  /**
   * The shop's plan can't buy the Delivery add-on: an admin switched it off for
   * that plan (Plan.deliveryAddonAllowed). Every plan, Free included, can by default.
   */
  ADDON_NEEDS_PLAN: 'ADDON_NEEDS_PLAN',
  /** Nothing to cancel, extend or refund. */
  NO_SUBSCRIPTION: 'NO_SUBSCRIPTION',
  /** Refund amount is more than what is left of the payment, or the payment isn't paid. */
  REFUND_INVALID: 'REFUND_INVALID',

  // Orders (U-16, U-17, S-11, S-12)
  /**
   * The shop doesn't take delivery orders now. details { reason: 'plan' | 'addon' |
   * 'delivery_off' | 'shop_not_live' }.
   */
  ORDERS_UNAVAILABLE: 'ORDERS_UNAVAILABLE',
  /** Outside the shop's delivery hours (or the shop is closed). */
  NOT_DELIVERING_NOW: 'NOT_DELIVERING_NOW',
  /** The address is farther than the shop delivers. details: { distanceM, radiusM } */
  OUTSIDE_DELIVERY_AREA: 'OUTSIDE_DELIVERY_AREA',
  /** details: { minOrderValue, subtotal } (paise) */
  BELOW_MIN_ORDER: 'BELOW_MIN_ORDER',
  /** Some items are hidden, out of stock or not from this shop. details: { itemIds } */
  ITEM_UNAVAILABLE: 'ITEM_UNAVAILABLE',
  /** Prices changed since the cart was shown. details: { subtotal, deliveryFee, total } */
  PRICE_CHANGED: 'PRICE_CHANGED',
  /** The saved location needs an address line and area before delivery. details: { missing } */
  ADDRESS_INCOMPLETE: 'ADDRESS_INCOMPLETE',
  /** The account has no phone: send `contactPhone` so the shop can call. */
  PHONE_REQUIRED: 'PHONE_REQUIRED',
  /** Owners and staff can't order from their own shop. */
  OWN_SHOP_ORDER: 'OWN_SHOP_ORDER',
  /** That status change isn't allowed. details: { status, allowed } */
  ORDER_STATE_INVALID: 'ORDER_STATE_INVALID',

  // Reports and moderation (U-20a, A-11, A-15)
  /** One report per user per shop every 30 days. details: { retryAfter } (seconds) */
  ALREADY_REPORTED: 'ALREADY_REPORTED',
  /** The user lost the report option after repeated dismissed reports. */
  REPORTING_DISABLED: 'REPORTING_DISABLED',
  /** The approval request was already approved or rejected. details: { status } */
  APPROVAL_DECIDED: 'APPROVAL_DECIDED',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Body of every error response. */
export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}
