import { HttpStatus } from '@nestjs/common';
import { ErrorCode, type itemInputSchema, variantLabel } from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';

type ItemInput = z.output<typeof itemInputSchema>;
type VariantInput = ItemInput['variants'][number];
type Tx = Prisma.TransactionClient;

/**
 * Item sizes (decided 14 Dec 2026): each size has its own price. An item with
 * sizes keeps a copy of its cheapest size's price and offer price (cheapest by
 * what the customer pays), so lists can say "from ₹X", sort offer items first
 * and search by price without reading the sizes.
 */
export function cheapestPrice(variants: readonly Pick<VariantInput, 'price' | 'offerPrice'>[]): {
  price: number;
  offerPrice: number | null;
} {
  let best = variants[0]!;
  for (const v of variants) {
    if ((v.offerPrice ?? v.price) < (best.offerPrice ?? best.price)) best = v;
  }
  return { price: best.price, offerPrice: best.offerPrice ?? null };
}

/** The item's own price fields: its input's, or a copy of the cheapest size's. */
export function itemPrice(input: Pick<ItemInput, 'price' | 'offerPrice' | 'variants'>): {
  price: number;
  offerPrice: number | null;
} {
  if (input.variants.length > 0) return cheapestPrice(input.variants);
  // The input schema requires a price when there are no sizes.
  return { price: input.price!, offerPrice: input.offerPrice ?? null };
}

/** The attribute names to store: the input's with variants, none without. */
export function optionNames(input: Pick<ItemInput, 'optionNames' | 'variants'>): string[] {
  return input.variants.length > 0 ? input.optionNames : [];
}

/**
 * Makes the item's sizes match the form: sizes sent with their `id` are
 * updated (carts holding them stay valid), new ones are added, and the rest
 * are deleted (past orders keep the label they copied). An `id` that isn't one
 * of this item's sizes is refused.
 */
export async function saveVariants(
  tx: Tx,
  itemId: string,
  variants: readonly VariantInput[],
): Promise<void> {
  const existing = await tx.itemVariant.findMany({ where: { itemId }, select: { id: true } });
  const known = new Set(existing.map((v) => v.id));
  if (variants.some((v) => v.id && !known.has(v.id))) {
    throw new AppError(
      ErrorCode.VALIDATION_FAILED,
      'One of the sizes is not part of this item. Reload the item and try again.',
      HttpStatus.BAD_REQUEST,
      { issues: [{ path: 'variants', message: 'A size changed meanwhile. Reload the item.' }] },
    );
  }
  const kept = new Set(variants.flatMap((v) => (v.id ? [v.id] : [])));
  const removed = [...known].filter((id) => !kept.has(id));
  if (removed.length > 0) await tx.itemVariant.deleteMany({ where: { id: { in: removed } } });
  for (const [sortOrder, v] of variants.entries()) {
    const data = {
      options: v.options,
      label: variantLabel(v.options),
      price: v.price,
      offerPrice: v.offerPrice ?? null,
      inStock: v.inStock,
      sortOrder,
    };
    if (v.id) await tx.itemVariant.update({ where: { id: v.id }, data });
    else await tx.itemVariant.create({ data: { itemId, ...data } });
  }
}
