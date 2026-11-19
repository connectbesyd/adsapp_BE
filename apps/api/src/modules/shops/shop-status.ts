import {
  ShopRequiredField,
  type ShopStatus,
  type ShopStatusCard,
  shopTimingsSchema,
} from '@adsapp/shared';

/** The shop fields that decide the status card and whether publishing is allowed. */
export interface ShopStatusFields {
  status: ShopStatus;
  statusReason: string | null;
  wizardStep: number;
  name: string;
  categoryId: string | null;
  areaId: string | null;
  addressLine: string | null;
  signboardPhoto: string | null;
  timings: unknown;
  whatsapp: string | null;
  publishedAt: Date | null;
  wentLiveAt: Date | null;
}

/** Wizard fields still needed before "Publish my shop" (S-02). */
export function missingForPublish(shop: ShopStatusFields): ShopRequiredField[] {
  const missing: ShopRequiredField[] = [];
  if (!shop.name.trim()) missing.push(ShopRequiredField.NAME);
  if (!shop.categoryId) missing.push(ShopRequiredField.CATEGORY);
  // areaId is set only together with the pin (and the address line).
  if (!shop.areaId || !shop.addressLine) missing.push(ShopRequiredField.LOCATION);
  if (!shop.signboardPhoto) missing.push(ShopRequiredField.SIGNBOARD_PHOTO);
  if (!shopTimingsSchema.safeParse(shop.timings).success) missing.push(ShopRequiredField.TIMINGS);
  if (!shop.whatsapp) missing.push(ShopRequiredField.WHATSAPP);
  return missing;
}

/** The single status card on the owner's dashboard (S-03). */
export function statusCard(shop: ShopStatusFields, goLiveDelayMinutes: number): ShopStatusCard {
  const goLiveAt =
    shop.status === 'going_live' && shop.publishedAt
      ? new Date(shop.publishedAt.getTime() + goLiveDelayMinutes * 60_000)
      : null;
  return {
    status: shop.status,
    statusReason:
      shop.status === 'paused' || shop.status === 'suspended' ? shop.statusReason : null,
    wizardStep: shop.wizardStep,
    missing: shop.status === 'setting_up' ? missingForPublish(shop) : [],
    publishedAt: shop.publishedAt?.toISOString() ?? null,
    goLiveAt: goLiveAt?.toISOString() ?? null,
    wentLiveAt: shop.wentLiveAt?.toISOString() ?? null,
  };
}
