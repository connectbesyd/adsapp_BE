import { ErrorCode, ITEM_VARIANT_LIMITS, itemInputSchema } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { argOf } from '../../testing/mock-args';
import { cheapestPrice, itemPrice, saveVariants } from './item-variants';

const V1 = '0196f2a0-0000-7000-8000-0000000000c1';
const V2 = '0196f2a0-0000-7000-8000-0000000000c2';
const V9 = '0196f2a0-0000-7000-8000-0000000000c9';

describe('Item sizes, each with its own price (decided 14 Dec 2026)', () => {
  const size = (label: string, price: number, offerPrice: number | null = null) => ({
    options: [label],
    price,
    offerPrice,
    inStock: true,
  });

  it('copies the cheapest size (by what the customer pays) onto the item', () => {
    expect(
      cheapestPrice([size('5 kg', 110000), size('2 kg', 50000, 45000), size('4 kg', 46000)]),
    ).toEqual({ price: 50000, offerPrice: 45000 });
    expect(itemPrice({ price: 999, offerPrice: null, variants: [size('1 kg', 30000)] })).toEqual({
      price: 30000,
      offerPrice: null,
    });
    expect(itemPrice({ price: 999, offerPrice: 800, variants: [] })).toEqual({
      price: 999,
      offerPrice: 800,
    });
  });

  it('the form: a price without sizes; with sizes, unique values, offer below price, at most 30', () => {
    const base = { name: 'Tea powder', optionNames: ['Size'] };
    expect(itemInputSchema.safeParse(base).success).toBe(false);
    expect(itemInputSchema.safeParse({ ...base, price: 100 }).success).toBe(true);
    expect(itemInputSchema.safeParse({ ...base, variants: [size('2 kg', 500)] }).success).toBe(
      true,
    );
    expect(
      itemInputSchema.safeParse({ ...base, variants: [size('2 kg', 500), size('2 KG', 600)] })
        .success,
    ).toBe(false);
    expect(itemInputSchema.safeParse({ ...base, variants: [size('2 kg', 500, 500)] }).success).toBe(
      false,
    );
    const many = Array.from({ length: ITEM_VARIANT_LIMITS.MAX + 1 }, (_, n) =>
      size(`${n} kg`, 100),
    );
    expect(itemInputSchema.safeParse({ ...base, variants: many }).success).toBe(false);
    // Variants need the attribute named.
    expect(
      itemInputSchema.safeParse({ name: 'Tea', optionNames: [], variants: [size('2 kg', 500)] })
        .success,
    ).toBe(false);
  });

  it('two attributes (16 Dec 2026): one value each, unique combinations, unique names', () => {
    const cake = (...v: [string, string, number][]) => ({
      name: 'Cake',
      optionNames: ['Size', 'Flavour'],
      variants: v.map(([s, f, price]) => ({ options: [s, f], price })),
    });
    const ok = (body: unknown) => itemInputSchema.safeParse(body).success;
    expect(ok(cake(['1 kg', 'Chocolate', 450], ['1 kg', 'Vanilla', 400]))).toBe(true);
    // The same combination twice, case ignored.
    expect(ok(cake(['1 kg', 'Chocolate', 450], ['1 KG', 'chocolate', 400]))).toBe(false);
    // A value missing for one attribute.
    expect(ok({ ...cake(), variants: [{ options: ['1 kg'], price: 450 }] })).toBe(false);
    // More than 2 attributes, or the same name twice.
    expect(ok({ ...cake(['1 kg', 'Chocolate', 450]), optionNames: ['Size', 'size'] })).toBe(false);
    expect(
      ok({
        name: 'Cake',
        optionNames: ['Size', 'Flavour', 'Shape'],
        variants: [{ options: ['1 kg', 'Chocolate', 'Heart'], price: 450 }],
      }),
    ).toBe(false);
  });

  describe('saveVariants', () => {
    const tx = {
      itemVariant: {
        findMany: jest.fn(),
        deleteMany: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      },
    };
    const run = (variants: Parameters<typeof saveVariants>[2]) =>
      saveVariants(tx as unknown as Prisma.TransactionClient, 'i1', variants);

    beforeEach(() => {
      jest.clearAllMocks();
      tx.itemVariant.findMany.mockResolvedValue([{ id: V1 }, { id: V2 }]);
    });

    it('keeps sizes sent with their id, adds new ones, deletes the rest, in form order', async () => {
      await run([{ id: V2, ...size('4 kg', 90000) }, { ...size('6 kg', 130000) }]);
      expect(tx.itemVariant.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [V1] } } });
      expect(argOf(tx.itemVariant.update)).toMatchObject({
        where: { id: V2 },
        data: { options: ['4 kg'], label: '4 kg', price: 90000, sortOrder: 0 },
      });
      expect(argOf(tx.itemVariant.create)).toMatchObject({
        data: { itemId: 'i1', label: '6 kg', sortOrder: 1 },
      });
    });

    it('builds the label from two values', async () => {
      await run([{ options: ['1 kg', 'Chocolate'], price: 45000, inStock: true }]);
      expect(argOf(tx.itemVariant.create)).toMatchObject({
        data: { options: ['1 kg', 'Chocolate'], label: '1 kg · Chocolate' },
      });
    });

    it('no sizes deletes them all (back to one price)', async () => {
      await run([]);
      expect(tx.itemVariant.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [V1, V2] } } });
    });

    it("refuses an id that isn't one of this item's sizes", async () => {
      const err = await run([{ id: V9, ...size('2 kg', 500) }]).catch((e: AppError) => e);
      expect(err).toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      expect(tx.itemVariant.deleteMany).not.toHaveBeenCalled();
    });
  });
});
