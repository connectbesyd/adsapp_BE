import { DEFAULT_SHOP_TIMINGS, ShopRequiredField, shopTimingsSchema } from '@adsapp/shared';
import { isImageKey } from '../media/media-keys';
import { shopMediaPrefix } from './shop-media.service';
import { makeSlug } from './shop-profile.service';
import { missingForPublish, type ShopStatusFields, statusCard } from './shop-status';

const complete: ShopStatusFields = {
  status: 'setting_up',
  statusReason: null,
  wizardStep: 5,
  name: 'Ravi Stores',
  categoryId: 'c1',
  pincode: '682030',
  addressLine: 'MG Road, Kakkanad',
  timings: DEFAULT_SHOP_TIMINGS,
  whatsapp: '+919000000001',
  publishedAt: null,
  wentLiveAt: null,
};

describe('shop status card (S-03)', () => {
  it('lists nothing missing for a complete shop', () => {
    expect(missingForPublish(complete)).toEqual([]);
  });

  it('lists every required field that is missing (S-02)', () => {
    const missing = missingForPublish({
      ...complete,
      categoryId: null,
      pincode: null,
      timings: null,
      whatsapp: null,
    });
    expect(missing).toEqual([
      ShopRequiredField.CATEGORY,
      ShopRequiredField.LOCATION,
      ShopRequiredField.TIMINGS,
      ShopRequiredField.WHATSAPP,
    ]);
  });

  it('publishes without any photos (shop-front, banner and gallery are optional)', () => {
    expect(missingForPublish(complete)).toEqual([]);
  });

  it('shows the go-live time for the countdown while going_live', () => {
    const publishedAt = new Date('2026-11-18T10:00:00Z');
    const card = statusCard({ ...complete, status: 'going_live', publishedAt }, 60);
    expect(card.goLiveAt).toBe('2026-11-18T11:00:00.000Z');
    expect(card.missing).toEqual([]);
  });

  it('shows the reason only when paused or suspended', () => {
    expect(
      statusCard({ ...complete, status: 'paused', statusReason: 'Reported' }, 60),
    ).toMatchObject({ statusReason: 'Reported', goLiveAt: null });
    expect(statusCard({ ...complete, status: 'live', statusReason: 'old' }, 60).statusReason).toBe(
      null,
    );
  });
});

describe('shop schemas', () => {
  it('rejects overlapping or inverted opening hours', () => {
    const bad = (mon: unknown) => shopTimingsSchema.safeParse({ ...DEFAULT_SHOP_TIMINGS, mon });
    expect(bad([{ open: '21:00', close: '09:00' }]).success).toBe(false);
    expect(
      bad([
        { open: '09:00', close: '13:00' },
        { open: '12:00', close: '18:00' },
      ]).success,
    ).toBe(false);
    expect(
      bad([
        { open: '09:00', close: '13:00' },
        { open: '16:00', close: '24:00' },
      ]).success,
    ).toBe(true);
  });
});

describe('shop media keys', () => {
  const SHOP = '0195a1b2-0000-7000-8000-000000000001';
  const key = (shop: string, kind: string) =>
    `shops/${shop}/${kind}/3f2b8c1e-1d2a-4b5c-9d8e-7f6a5b4c3d2e`;

  it('accepts only keys issued for this shop and this kind of image', () => {
    const isShopMediaKey = (shopId: string, kind: 'signboard' | 'logo', k: string) =>
      isImageKey(k, shopMediaPrefix(shopId, kind));
    expect(isShopMediaKey(SHOP, 'signboard', key(SHOP, 'signboard'))).toBe(true);
    // The old single-file form (with an extension) is no longer accepted.
    expect(isShopMediaKey(SHOP, 'signboard', `${key(SHOP, 'signboard')}.jpg`)).toBe(false);
    expect(isShopMediaKey(SHOP, 'logo', key(SHOP, 'signboard'))).toBe(false);
    expect(
      isShopMediaKey(SHOP, 'signboard', key('0195a1b2-0000-7000-8000-000000000002', 'signboard')),
    ).toBe(false);
    expect(isShopMediaKey(SHOP, 'signboard', `../${key(SHOP, 'signboard')}`)).toBe(false);
  });
});

describe('makeSlug', () => {
  it('makes a URL-safe slug with a random suffix', () => {
    expect(makeSlug("Ravi's Fancy Store!")).toMatch(/^ravis-fancy-store-[0-9a-z]{4}$/);
    expect(makeSlug('ശ്രീ സ്റ്റോർസ്')).toMatch(/^shop-[0-9a-z]{4}$/);
    expect(makeSlug('Same')).not.toBe(makeSlug('Same'));
  });
});
