import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type importItemsSchema,
  type catalogUploadSchema,
  type Item,
  type itemInputSchema,
  type ItemList,
  type Media,
  ShopMediaKind,
  type UploadTicket,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { INCOMING_PREFIX } from '../media/media-keys';
import { ShopMediaService, shopMediaPrefix } from '../shops/shop-media.service';
import { toItem } from './catalog.mapper';
import { PlanLimitService } from './plan-limit.service';

type ItemInput = z.output<typeof itemInputSchema>;
type ImportInput = z.output<typeof importItemsSchema>;
type UploadInput = z.output<typeof catalogUploadSchema>;

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'Item not found.', HttpStatus.NOT_FOUND);
const itemRemoved = () =>
  new AppError(
    ErrorCode.CONTENT_REMOVED,
    "Adsapp removed this item, so it can't be shown again. Contact support if you think this is a mistake.",
    HttpStatus.CONFLICT,
  );

/**
 * The shop's store items (S-06, S-07): add, edit, hide, bulk add. Only shops
 * that take orders can list items (ITEMS_NEED_ORDERS otherwise); when a shop
 * stops taking orders its items are kept but read-only and hidden from
 * customers. Items are unlimited, with or without an offer price: the plan
 * limits offer posts, not items.
 */
@Injectable()
export class ItemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limits: PlanLimitService,
    private readonly media: ShopMediaService,
  ) {}

  /** Every item, hidden ones too; offer items first (S-07); and whether items are enabled. */
  async list(shopId: string): Promise<ItemList> {
    const [rows, access] = await Promise.all([
      this.prisma.item.findMany({
        where: { shopId },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.limits.itemsAccess(this.prisma, shopId),
    ]);
    const items = rows
      .map((r) => toItem(r, (k) => this.media.url(k)))
      .sort((a, b) => Number(b.isOfferItem) - Number(a.isOfferItem));
    return { items, itemsEnabled: access.enabled };
  }

  /** Item photos need items to be enabled; offer photos (kind `poster`) don't. */
  async createUpload(shopId: string, input: UploadInput): Promise<UploadTicket> {
    if (input.kind === ShopMediaKind.ITEM)
      await this.limits.assertItemsAllowed(this.prisma, shopId);
    return this.media.createUpload(shopId, input);
  }

  /** Confirms an item or offer photo upload (item photos need items to be enabled). */
  async confirmUpload(shopId: string, key: string): Promise<Media> {
    const prefix = `${INCOMING_PREFIX}${shopMediaPrefix(shopId, ShopMediaKind.ITEM)}`;
    if (key.startsWith(prefix)) await this.limits.assertItemsAllowed(this.prisma, shopId);
    return this.media.confirm(shopId, [ShopMediaKind.POSTER, ShopMediaKind.ITEM], key);
  }

  async create(shopId: string, input: ItemInput): Promise<Item> {
    if (input.photo)
      await this.media.assertKeys(shopId, ShopMediaKind.ITEM, [input.photo], 'photo');
    const row = await this.prisma.$transaction(async (tx) => {
      await this.limits.assertItemsAllowed(tx, shopId);
      return tx.item.create({ data: { shopId, ...fields(input), photo: input.photo ?? null } });
    });
    return toItem(row, (k) => this.media.url(k));
  }

  /**
   * Replaces the whole item. An item a manager removed can still be edited
   * but stays hidden.
   */
  async replace(shopId: string, id: string, input: ItemInput): Promise<Item> {
    if (input.photo)
      await this.media.assertKeys(shopId, ShopMediaKind.ITEM, [input.photo], 'photo');
    const row = await this.prisma.$transaction(async (tx) => {
      const current = await tx.item.findFirst({ where: { id, shopId } });
      if (!current) throw notFound();
      if (current.removedAt && !input.isHidden) throw itemRemoved();
      await this.limits.assertItemsAllowed(tx, shopId);
      return tx.item.update({
        where: { id },
        data: { ...fields(input), photo: input.photo ?? null },
      });
    });
    return toItem(row, (k) => this.media.url(k));
  }

  /** Bulk add (S-06): rows parsed from a CSV by the web app; all or nothing. */
  async import(shopId: string, input: ImportInput): Promise<{ created: number }> {
    return this.prisma.$transaction(async (tx) => {
      await this.limits.assertItemsAllowed(tx, shopId);
      const { count } = await tx.item.createMany({
        data: input.items.map((i) => ({ shopId, ...fields(i) })),
      });
      return { created: count };
    });
  }
}

function fields(i: Omit<ItemInput, 'photo'>) {
  return {
    name: i.name,
    description: i.description ?? null,
    category: i.category ?? null,
    price: i.price,
    offerPrice: i.offerPrice ?? null,
    inStock: i.inStock,
    isHidden: i.isHidden,
  };
}
