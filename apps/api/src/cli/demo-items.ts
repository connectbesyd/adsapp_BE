// Demo store items for `demo:data` (S-06): one-price items, items with one
// option (sizes) and items with two options (decided 16 Dec 2026), including
// out-of-stock combinations and combinations a shop doesn't sell, so the
// shop page's chips and the owner's item form can be tried locally.
// Written directly (no API), so the package's item limit is not checked.

import { variantLabel } from '@adsapp/shared';
import type { PrismaClient } from '../generated/prisma/client';
import { cheapestPrice } from '../modules/catalog/item-variants';

/** price / offer price in rupees; `out` = out of stock. */
type DemoVariant = [options: string[], price: number, offer?: number | null, out?: 'out'];

interface DemoItem {
  name: string;
  category: string;
  description?: string;
  /** One-price items only. */
  price?: number;
  offer?: number;
  optionNames?: string[];
  variants?: DemoVariant[];
}

export const DEMO_ITEMS: DemoItem[] = [
  {
    name: 'Birthday cake',
    category: 'Cakes',
    description: 'Fresh cream, made to order. 500 g Vanilla is not made.',
    optionNames: ['Size', 'Flavour'],
    variants: [
      [['500 g', 'Chocolate'], 350],
      [['500 g', 'Black forest'], 380, 340],
      [['1 kg', 'Chocolate'], 650, 599],
      [['1 kg', 'Vanilla'], 600],
      [['1 kg', 'Black forest'], 700, null, 'out'],
      [['2 kg', 'Chocolate'], 1250],
      [['2 kg', 'Vanilla'], 1150],
      [['2 kg', 'Black forest'], 1350],
    ],
  },
  {
    name: 'Cotton T-shirt',
    category: 'Clothing',
    optionNames: ['Size', 'Colour'],
    variants: [
      [['S', 'Black'], 399],
      [['S', 'White'], 399],
      [['M', 'Black'], 399, 349],
      [['M', 'White'], 399, 349],
      [['M', 'Navy'], 449],
      [['L', 'Black'], 429],
      [['L', 'White'], 429, null, 'out'],
      [['L', 'Navy'], 449],
      [['XL', 'Black'], 459],
    ],
  },
  {
    name: 'Tea powder',
    category: 'Groceries',
    optionNames: ['Size'],
    variants: [
      [['250 g'], 120],
      [['500 g'], 230, 210],
      [['1 kg'], 440],
      [['2 kg'], 860, null, 'out'],
    ],
  },
  {
    name: 'Fresh juice',
    category: 'Drinks',
    optionNames: ['Flavour'],
    variants: [
      [['Orange'], 60],
      [['Pineapple'], 70],
      [['Watermelon'], 50, 45],
      [['Mango'], 80, null, 'out'],
    ],
  },
  { name: 'Coconut oil 1 L', category: 'Groceries', price: 280, offer: 249 },
  { name: 'Steel water bottle', category: 'Home', price: 450 },
];

const paise = (rupees: number) => Math.round(rupees * 100);

/**
 * Creates or replaces the demo items of one shop. Ids come from `idOf`, so a
 * second run updates the same rows (variants a run no longer lists are deleted;
 * past orders keep their copied label).
 */
export async function seedItems(
  prisma: PrismaClient,
  shopId: string,
  idOf: (name: string) => string,
): Promise<number> {
  for (const [sortOrder, d] of DEMO_ITEMS.entries()) {
    const id = idOf(`item:${d.name}`);
    const variants = (d.variants ?? []).map(([options, price, offer, out], n) => ({
      id: idOf(`variant:${d.name}:${variantLabel(options)}`),
      options,
      label: variantLabel(options),
      price: paise(price),
      offerPrice: offer == null ? null : paise(offer),
      inStock: out !== 'out',
      sortOrder: n,
    }));
    const own = variants.length
      ? cheapestPrice(variants)
      : { price: paise(d.price!), offerPrice: d.offer == null ? null : paise(d.offer) };
    const data = {
      name: d.name,
      category: d.category,
      description: d.description ?? null,
      ...own,
      optionNames: variants.length ? d.optionNames! : [],
      inStock: true,
      isHidden: false,
      sortOrder,
    };
    await prisma.$transaction(async (tx) => {
      await tx.item.upsert({ where: { id }, create: { id, shopId, ...data }, update: data });
      await tx.itemVariant.deleteMany({
        where: { itemId: id, id: { notIn: variants.map((v) => v.id) } },
      });
      for (const { id: vid, ...v } of variants) {
        await tx.itemVariant.upsert({
          where: { id: vid },
          create: { id: vid, itemId: id, ...v },
          update: v,
        });
      }
    });
  }
  return DEMO_ITEMS.length;
}
