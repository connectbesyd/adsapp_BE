import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  ITEM_LIMITS,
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
import { SettingsService } from '../../common/settings/settings.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { INCOMING_PREFIX } from '../media/media-keys';
import { ShopMediaService, shopMediaPrefix } from '../shops/shop-media.service';
import { itemInclude, toItem } from './catalog.mapper';
import { itemPrice, optionNames, saveVariants } from './item-variants';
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
 * customers. A shop has at most its package's `maxItems` items (Basic + Delivery
 * 50, Premium + Delivery 100 by default), never more than the admin setting
 * `maxItemsPerShop` (ITEMS_LIMIT_REACHED, audit LIM-15), and the list comes a
 * page at a time. An item can have up to 30 variants (combinations of up to 2
 * attributes such as Size and Flavour), each with its own price
 * (`item-variants.ts`); variants don't count against the item limit.
 */
@Injectable()
export class ItemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limits: PlanLimitService,
    private readonly media: ShopMediaService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * One page of items, hidden ones too; offer items first (S-07), then the
   * shop's order and name; and whether items are enabled.
   */
  async list(shopId: string, page = 1): Promise<ItemList> {
    const size = ITEM_LIMITS.PAGE_SIZE;
    const { maxItemsPerShop } = await this.settings.get();
    const [ids, total, access, cap] = await Promise.all([
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM items WHERE shop_id = ${shopId}::uuid
        ORDER BY (offer_price IS NULL), sort_order, name, id
        LIMIT ${size + 1} OFFSET ${(page - 1) * size}`,
      this.prisma.item.count({ where: { shopId } }),
      this.limits.itemsAccess(this.prisma, shopId),
      this.limits.itemLimit(this.prisma, shopId, maxItemsPerShop),
    ]);
    const pageIds = ids.slice(0, size).map((r) => r.id);
    const rows = await this.prisma.item.findMany({
      where: { id: { in: pageIds } },
      include: itemInclude,
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const items = pageIds.flatMap((id) => {
      const row = byId.get(id);
      return row ? [toItem(row, (k) => this.media.url(k))] : [];
    });
    return {
      items,
      page,
      hasMore: ids.length > size,
      total,
      limit: cap.limit,
      itemsEnabled: access.enabled,
    };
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
    const { maxItemsPerShop } = await this.settings.get();
    const row = await this.prisma.$transaction(async (tx) => {
      await this.limits.assertItemsAllowed(tx, shopId);
      const cap = await this.limits.itemLimit(tx, shopId, maxItemsPerShop);
      await assertRoomForItems(tx, shopId, 1, cap);
      const item = await tx.item.create({
        data: {
          shopId,
          ...fields(input),
          ...itemPrice(input),
          optionNames: optionNames(input),
          photo: input.photo ?? null,
        },
      });
      await saveVariants(tx, item.id, input.variants);
      return tx.item.findUniqueOrThrow({ where: { id: item.id }, include: itemInclude });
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
      await saveVariants(tx, id, input.variants);
      return tx.item.update({
        where: { id },
        data: {
          ...fields(input),
          ...itemPrice(input),
          optionNames: optionNames(input),
          photo: input.photo ?? null,
        },
        include: itemInclude,
      });
    });
    return toItem(row, (k) => this.media.url(k));
  }

  /** Bulk add (S-06): rows parsed from a CSV by the web app; all or nothing. */
  async import(shopId: string, input: ImportInput): Promise<{ created: number }> {
    const { maxItemsPerShop } = await this.settings.get();
    return this.prisma.$transaction(async (tx) => {
      await this.limits.assertItemsAllowed(tx, shopId);
      const cap = await this.limits.itemLimit(tx, shopId, maxItemsPerShop);
      await assertRoomForItems(tx, shopId, input.items.length, cap);
      const { count } = await tx.item.createMany({
        data: input.items.map((i) => ({
          shopId,
          ...fields(i),
          price: i.price,
          offerPrice: i.offerPrice ?? null,
        })),
      });
      return { created: count };
    });
  }
}

/**
 * ITEMS_LIMIT_REACHED when adding `adding` items would pass the shop's item
 * limit (its package's `maxItems`, or the `maxItemsPerShop` setting when lower).
 * Locks the shop row, so two requests at once can't both pass the check.
 */
export async function assertRoomForItems(
  tx: Prisma.TransactionClient,
  shopId: string,
  adding: number,
  { limit, by }: { limit: number; by: 'package' | 'platform' },
): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM shops WHERE id = ${shopId}::uuid FOR UPDATE`;
  const count = await tx.item.count({ where: { shopId } });
  if (count + adding <= limit) return;
  const n = limit.toLocaleString('en-IN');
  const who =
    by === 'package' ? `Your package allows ${n} items` : `A shop can have at most ${n} items`;
  throw new AppError(
    ErrorCode.ITEMS_LIMIT_REACHED,
    count >= limit
      ? by === 'package'
        ? `${who}. Remove some, or choose a bigger package, to add more.`
        : `${who}. Remove some to add more.`
      : `${who}; you have ${count.toLocaleString('en-IN')}, so you can add ${limit - count} more.`,
    HttpStatus.CONFLICT,
    { limit, count, by },
  );
}

/** Everything but the photo and the price (`itemPrice`: sizes decide it when there are any). */
function fields(i: Pick<ItemInput, 'name' | 'description' | 'category' | 'inStock' | 'isHidden'>) {
  return {
    name: i.name,
    description: i.description ?? null,
    category: i.category ?? null,
    inStock: i.inStock,
    isHidden: i.isHidden,
  };
}
