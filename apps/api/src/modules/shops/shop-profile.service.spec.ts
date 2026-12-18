import { createShopSchema, ErrorCode, shopBasicsSchema, shopSocialSchema } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { argOf } from '../../testing/mock-args';
import type { PlacesService } from '../places/places.service';
import { ShopMediaService } from './shop-media.service';
import { ShopProfileService } from './shop-profile.service';
import { MediaService } from '../media/media.service';

const SHOP = '0195a1b2-0000-7000-8000-000000000001';
const KEY = (kind: string) => `shops/${SHOP}/${kind}/3f2b8c1e-1d2a-4b5c-9d8e-7f6a5b4c3d2e`;

describe('ShopProfileService (S-02)', () => {
  const shopRow = {
    id: SHOP,
    slug: 'ravi-stores-ab12',
    name: 'Ravi Stores',
    description: null,
    category: null,
    area: null,
    logo: null,
    signboardPhoto: null,
    bannerImage: null,
    photos: [],
    addressLine: null,
    landmark: null,
    pincode: null,
    timings: null,
    whatsapp: '+919000000001',
    landline: null,
    instagramUrl: null,
    facebookUrl: null,
    youtubeUrl: null,
    linkedinUrl: null,
    deliveryEnabled: false,
    deliveryAddonUntil: null,
    deliveryRadiusM: null,
    deliveryFee: null,
    minOrderValue: null,
    planCode: 'free',
    followerCount: 0,
    status: 'setting_up',
    statusReason: null,
    wizardStep: 1,
    categoryId: 'c1',
    areaId: null,
    publishedAt: null,
    wentLiveAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const shop = {
    create: jest.fn().mockResolvedValue({ id: SHOP }),
    findUnique: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    update: jest.fn(),
  };
  const user = { findUniqueOrThrow: jest.fn() };
  const tx = { shop, $executeRaw: jest.fn() };
  const prisma = {
    shop,
    user,
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const places = {
    findActiveCategory: jest.fn(),
    assertPincode: jest.fn(),
    placeRef: jest.fn().mockResolvedValue(null),
  };
  const storage = {
    media: (k: string) => ({ key: k, url: `https://cdn/${k}`, sizes: { sm: '', md: '', lg: '' } }),
    exists: jest.fn().mockResolvedValue(true),
  };
  const media = new ShopMediaService(
    storage as never,
    { consume: jest.fn() } as never,
    new MediaService(
      storage as never,
      { consume: jest.fn() } as never,
      {} as never,
      {} as never,
      { add: () => Promise.resolve() } as never,
    ),
  );
  const service = new ShopProfileService(
    prisma as unknown as PrismaService,
    places as unknown as PlacesService,
    media,
    { get: () => 60 } as never,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);
  const basics = { name: 'Ravi Stores', categoryId: '0195a1b2-0000-7000-8000-0000000000c1' };

  beforeEach(() => {
    jest.clearAllMocks();
    places.findActiveCategory.mockResolvedValue({ id: 'c1' });
    user.findUniqueOrThrow.mockResolvedValue({ phone: '+919000000001', shop: null });
    shop.findUniqueOrThrow.mockResolvedValue(shopRow);
  });

  describe('create (step 1)', () => {
    it('creates the shop in setting_up with WhatsApp prefilled from the verified phone', async () => {
      const result = await service.create('owner', basics);
      expect(argOf(shop.create)).toMatchObject({
        data: { ownerId: 'owner', name: 'Ravi Stores', whatsapp: '+919000000001', wizardStep: 1 },
      });
      expect(result.statusCard.status).toBe('setting_up');
      // No Delivery add-on yet: no delivery, no store items (S-06).
      expect(result).toMatchObject({
        deliveryAddonActive: false,
        deliveryLive: false,
        itemsEnabled: false,
      });
    });

    it('saves the referral code typed at creation, upper case', async () => {
      const input = createShopSchema.parse({ ...basics, referralCode: '  ravi-42-m ' });
      await service.create('owner', input);
      expect(argOf(shop.create)).toMatchObject({ data: { referralCode: 'RAVI-42-M', referralCodeKey: 'RAVI42M' } });
    });

    it('saves no referral code when none or an empty one is typed', async () => {
      await service.create('owner', createShopSchema.parse({ ...basics, referralCode: '' }));
      expect(argOf(shop.create)).toMatchObject({ data: { referralCode: null, referralCodeKey: null } });
    });

    it('refuses a referral code with other characters or over 30 long', () => {
      expect(createShopSchema.safeParse({ ...basics, referralCode: 'RAVI 42' }).success).toBe(false);
      expect(createShopSchema.safeParse({ ...basics, referralCode: 'A'.repeat(31) }).success).toBe(false);
    });

    it('never changes the referral code after creation (PUT /shop/basics drops it)', () => {
      expect(shopBasicsSchema.parse({ ...basics, referralCode: 'X1' })).not.toHaveProperty('referralCode');
    });

    it('allows one shop per owner', async () => {
      user.findUniqueOrThrow.mockResolvedValue({ phone: null, shop: { id: SHOP } });
      await expect(errorCode(service.create('owner', basics))).resolves.toBe(
        ErrorCode.SHOP_ALREADY_EXISTS,
      );
    });

    it('needs an active category', async () => {
      places.findActiveCategory.mockResolvedValue(null);
      await expect(errorCode(service.create('owner', basics))).resolves.toBe(
        ErrorCode.CATEGORY_INVALID,
      );
      expect(shop.create).not.toHaveBeenCalled();
    });
  });

  describe('location (step 2)', () => {
    const location = {
      lat: 10.0159,
      lng: 76.3419,
      addressLine: 'Seaport-Airport Road',
      pincode: '682030',
    };

    it('takes any pin in India with a known pincode', async () => {
      await service.updateLocation(SHOP, location);
      expect(places.assertPincode).toHaveBeenCalledWith('682030');
      expect(argOf(shop.update)).toMatchObject({ data: { pincode: '682030', wizardStep: 2 } });
      expect(tx.$executeRaw).toHaveBeenCalled();
    });

    it('refuses a pin outside India', async () => {
      await expect(
        errorCode(service.updateLocation(SHOP, { ...location, lat: 51.5, lng: -0.12 })),
      ).resolves.toBe(ErrorCode.OUTSIDE_SERVICE_AREA);
      expect(shop.update).not.toHaveBeenCalled();
    });

    it('refuses a pincode India Post doesn’t have', async () => {
      places.assertPincode.mockRejectedValueOnce(
        new AppError(ErrorCode.VALIDATION_FAILED, 'Unknown', 400),
      );
      await expect(errorCode(service.updateLocation(SHOP, location))).resolves.toBe(
        ErrorCode.VALIDATION_FAILED,
      );
      expect(shop.update).not.toHaveBeenCalled();
    });
  });

  describe('photos (step 3)', () => {
    it('saves keys issued for this shop and keeps the furthest wizard step', async () => {
      shop.findUniqueOrThrow.mockResolvedValue({ ...shopRow, wizardStep: 5 });
      await service.updatePhotos(SHOP, {
        signboardPhoto: KEY('signboard'),
        photos: [KEY('photo'), KEY('photo')],
      });
      expect(argOf(shop.update)).toMatchObject({
        data: { signboardPhoto: KEY('signboard'), photos: [KEY('photo')], wizardStep: 5 },
      });
    });

    it('can be saved with no photos at all, clearing old ones', async () => {
      await service.updatePhotos(SHOP, { photos: [] });
      expect(argOf(shop.update)).toMatchObject({
        data: { signboardPhoto: null, bannerImage: null, photos: [] },
      });
    });

    it('refuses a key from another field or another shop', async () => {
      await expect(
        errorCode(service.updatePhotos(SHOP, { signboardPhoto: KEY('logo'), photos: [] })),
      ).resolves.toBe(ErrorCode.MEDIA_INVALID);
      await expect(
        errorCode(
          service.updatePhotos(SHOP, {
            signboardPhoto: KEY('signboard').replace(SHOP, '0195a1b2-0000-7000-8000-000000000009'),
            photos: [],
          }),
        ),
      ).resolves.toBe(ErrorCode.MEDIA_INVALID);
      expect(shop.update).not.toHaveBeenCalled();
    });
  });

  describe('social links', () => {
    it('saves the links as given and clears the missing ones', async () => {
      const input = shopSocialSchema.parse({ instagram: 'instagram.com/ravistores', youtube: '' });
      await service.updateSocial(SHOP, input);
      expect(argOf(shop.update)).toEqual({
        where: { id: SHOP },
        data: {
          instagramUrl: 'https://instagram.com/ravistores',
          facebookUrl: null,
          youtubeUrl: null,
          linkedinUrl: null,
        },
      });
    });

    it('is not a wizard step', async () => {
      await service.updateSocial(SHOP, shopSocialSchema.parse({}));
      expect(argOf<{ data: object }>(shop.update).data).not.toHaveProperty('wizardStep');
    });

    it('is blocked while the shop is suspended', async () => {
      shop.findUniqueOrThrow.mockResolvedValue({ ...shopRow, status: 'suspended' });
      await expect(errorCode(service.updateSocial(SHOP, shopSocialSchema.parse({})))).resolves.toBe(
        ErrorCode.SHOP_SUSPENDED,
      );
      expect(shop.update).not.toHaveBeenCalled();
    });
  });

  describe('updateBasics category', () => {
    it('keeps a category that was suspended after the shop picked it', async () => {
      shop.findUniqueOrThrow.mockResolvedValue({ ...shopRow, categoryId: basics.categoryId });
      places.findActiveCategory.mockResolvedValue(null);
      await service.updateBasics(SHOP, basics);
      expect(places.findActiveCategory).not.toHaveBeenCalled();
      expect(shop.update).toHaveBeenCalled();
    });

    it('refuses a move to a suspended category', async () => {
      shop.findUniqueOrThrow.mockResolvedValue({ ...shopRow, categoryId: 'other' });
      places.findActiveCategory.mockResolvedValue(null);
      await expect(errorCode(service.updateBasics(SHOP, basics))).resolves.toBe(
        ErrorCode.CATEGORY_INVALID,
      );
      expect(shop.update).not.toHaveBeenCalled();
    });
  });

  it('blocks edits while the shop is suspended', async () => {
    shop.findUniqueOrThrow.mockResolvedValue({ ...shopRow, status: 'suspended' });
    await expect(errorCode(service.updateBasics(SHOP, basics))).resolves.toBe(
      ErrorCode.SHOP_SUSPENDED,
    );
  });
});
