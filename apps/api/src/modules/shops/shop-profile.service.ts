import { randomBytes } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  deliveryAddonActive,
  ErrorCode,
  normaliseCreatorCode,
  type OwnerShop,
  type createShopSchema,
  type shopBasicsSchema,
  type shopContactSchema,
  type shopSocialSchema,
  type shopLocationSchema,
  ShopMediaKind,
  type shopPhotosSchema,
  shopTakesOrders,
  ShopWizardStep,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { isUniqueViolation } from '../../common/errors/prisma-errors';
import { type Env } from '../../config/env.schema';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { assertInIndia, PlacesService } from '../places/places.service';
import { categoryInvalid, shopExists, shopSuspended } from './shop-errors';
import { type LatLng, ownerShopInclude, toOwnerShop } from './shop.mapper';
import { ShopMediaService } from './shop-media.service';
import { statusCard } from './shop-status';

type Basics = z.output<typeof shopBasicsSchema>;
type NewShop = z.output<typeof createShopSchema>;
type Location = z.output<typeof shopLocationSchema>;
type Photos = z.output<typeof shopPhotosSchema>;
type Contact = z.output<typeof shopContactSchema>;
type Social = z.output<typeof shopSocialSchema>;

/**
 * The shop details wizard (S-02) and, after publishing, the Shop profile page:
 * the same step endpoints edit the shop at any status except `suspended`.
 * Each step saves at once and records the furthest step reached, so the
 * owner resumes where they stopped. Edits while `going_live` never restart
 * the go-live timer (rule 3).
 */
@Injectable()
export class ShopProfileService {
  private readonly goLiveDelayMinutes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly places: PlacesService,
    private readonly media: ShopMediaService,
    config: ConfigService<Env, true>,
  ) {
    this.goLiveDelayMinutes = config.get('SHOP_GO_LIVE_DELAY_MINUTES', { infer: true });
  }

  /** Step 1 creates the shop. One shop per owner; WhatsApp defaults to the verified phone. */
  async create(ownerId: string, input: NewShop): Promise<OwnerShop> {
    if (input.logo) {
      // Upload URLs need the shop id: upload the logo after this call, then save basics again.
      throw new AppError(
        ErrorCode.MEDIA_INVALID,
        'Add the logo after the shop is created.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { field: 'logo' },
      );
    }
    await this.assertCategory(input.categoryId);
    const owner = await this.prisma.user.findUniqueOrThrow({
      where: { id: ownerId },
      select: { phone: true, shop: { select: { id: true } } },
    });
    if (owner.shop) throw shopExists();

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const shop = await this.prisma.shop.create({
          data: {
            ownerId,
            name: input.name,
            slug: makeSlug(input.name),
            categoryId: input.categoryId,
            description: input.description ?? null,
            referralCode: input.referralCode ?? null,
            // Matched to creator codes for the creator's dashboard (shops that used their code).
            referralCodeKey: input.referralCode ? normaliseCreatorCode(input.referralCode) : null,
            whatsapp: owner.phone,
            wizardStep: ShopWizardStep.BASICS,
          },
          select: { id: true },
        });
        return this.get(shop.id);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        // Either the owner's shop was created by a parallel request, or the slug clashed.
        const existing = await this.prisma.shop.findUnique({
          where: { ownerId },
          select: { id: true },
        });
        if (existing) throw shopExists();
      }
    }
    throw new Error('Could not generate a unique shop slug');
  }

  async get(shopId: string): Promise<OwnerShop> {
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      include: ownerShopInclude,
    });
    const location = await this.readLocation(shopId);
    const live = shopTakesOrders(shop);
    return toOwnerShop(
      shop,
      location,
      statusCard(shop, this.goLiveDelayMinutes),
      (key) => this.media.url(key),
      { addonActive: deliveryAddonActive(shop), live },
      await this.places.placeRef(shop.pincode),
    );
  }

  async updateBasics(shopId: string, input: Basics): Promise<OwnerShop> {
    const current = await this.editable(shopId);
    // A shop may keep a category that admins have since suspended; it can't pick one.
    if (input.categoryId !== current.categoryId) await this.assertCategory(input.categoryId);
    if (input.logo) await this.media.assertKeys(shopId, ShopMediaKind.LOGO, [input.logo], 'logo');
    await this.save(shopId, current, ShopWizardStep.BASICS, {
      name: input.name,
      categoryId: input.categoryId,
      description: input.description ?? null,
      logo: input.logo ?? null,
    });
    return this.get(shopId);
  }

  /**
   * Step 2: the pin, anywhere in India (else OUTSIDE_SERVICE_AREA), and the
   * address with a pincode from India Post's directory (rule 3). The pincode
   * makes the shop part of that place.
   */
  async updateLocation(shopId: string, input: Location): Promise<OwnerShop> {
    const current = await this.editable(shopId);
    assertInIndia(input);
    await this.places.assertPincode(input.pincode);

    await this.prisma.$transaction(async (tx) => {
      await tx.shop.update({
        where: { id: shopId },
        data: {
          addressLine: input.addressLine,
          landmark: input.landmark ?? null,
          pincode: input.pincode,
          wizardStep: Math.max(current.wizardStep, ShopWizardStep.LOCATION),
        },
      });
      await tx.$executeRaw`
        UPDATE shops
        SET location = ST_SetSRID(ST_MakePoint(${input.lng}, ${input.lat}), 4326)::geography
        WHERE id = ${shopId}::uuid`;
    });
    return this.get(shopId);
  }

  /** Step 3, optional: shop-front photo, banner and gallery. A missing one is cleared. */
  async updatePhotos(shopId: string, input: Photos): Promise<OwnerShop> {
    const current = await this.editable(shopId);
    const photos = [...new Set(input.photos)];
    await Promise.all([
      input.signboardPhoto &&
        this.media.assertKeys(
          shopId,
          ShopMediaKind.SIGNBOARD,
          [input.signboardPhoto],
          'signboardPhoto',
        ),
      input.bannerImage &&
        this.media.assertKeys(shopId, ShopMediaKind.BANNER, [input.bannerImage], 'bannerImage'),
      this.media.assertKeys(shopId, ShopMediaKind.PHOTO, photos, 'photos'),
    ]);

    await this.save(shopId, current, ShopWizardStep.PHOTOS, {
      signboardPhoto: input.signboardPhoto ?? null,
      bannerImage: input.bannerImage ?? null,
      photos,
    });
    return this.get(shopId);
  }

  /** Step 4: opening hours, weekly holiday, WhatsApp and landline. */
  async updateContact(shopId: string, input: Contact): Promise<OwnerShop> {
    const current = await this.editable(shopId);
    await this.save(shopId, current, ShopWizardStep.CONTACT, {
      timings: input.timings,
      whatsapp: input.whatsapp,
      landline: input.landline ?? null,
    });
    return this.get(shopId);
  }

  /**
   * Social links (shop page icons). Not a wizard step: any time after the
   * shop exists, not while suspended. Every link is replaced; a missing one is cleared.
   */
  async updateSocial(shopId: string, input: Social): Promise<OwnerShop> {
    await this.editable(shopId);
    await this.prisma.shop.update({
      where: { id: shopId },
      data: {
        instagramUrl: input.instagram,
        facebookUrl: input.facebook,
        youtubeUrl: input.youtube,
        linkedinUrl: input.linkedin,
      },
    });
    return this.get(shopId);
  }

  private async editable(
    shopId: string,
  ): Promise<{ wizardStep: number; categoryId: string | null }> {
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { status: true, wizardStep: true, categoryId: true },
    });
    if (shop.status === 'suspended') throw shopSuspended();
    return shop;
  }

  private async save(
    shopId: string,
    current: { wizardStep: number },
    step: number,
    data: Prisma.ShopUncheckedUpdateInput,
  ): Promise<void> {
    await this.prisma.shop.update({
      where: { id: shopId },
      data: { ...data, wizardStep: Math.max(current.wizardStep, step) },
    });
  }

  private async assertCategory(categoryId: string): Promise<void> {
    if (!(await this.places.findActiveCategory(categoryId))) throw categoryInvalid();
  }

  private async readLocation(shopId: string): Promise<LatLng | null> {
    const rows = await this.prisma.$queryRaw<LatLng[]>`
      SELECT ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
      FROM shops
      WHERE id = ${shopId}::uuid AND location IS NOT NULL`;
    return rows[0] ?? null;
  }
}

/** "Ravi's Fancy Store" → "ravis-fancy-store-k3x9" (share links, U-19). */
export function makeSlug(name: string): string {
  const base =
    name
      .normalize('NFKD')
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50)
      .replace(/-+$/, '') || 'shop';
  const suffix = randomBytes(4).readUInt32BE(0).toString(36).slice(-4).padStart(4, '0');
  return `${base}-${suffix}`;
}
