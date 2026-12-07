import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { addPaidCredits, creditsView, refundCredit, takeCredit } from './whatsapp-credits';

// 15 Dec 2026, 12:00 IST.
const NOW = new Date('2026-12-15T06:30:00Z');
const MONTH = '2026-12';

function fakeTx(opts: {
  paid: number;
  planMonth: string | null;
  planUsed: number;
  allowance: number;
  deliveryActive?: boolean;
}) {
  const tx = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(() =>
      Promise.resolve([
        { paid_credits: opts.paid, plan_month: opts.planMonth, plan_used: opts.planUsed },
      ]),
    ),
    shop: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          deliveryAddonUntil:
            opts.deliveryActive === false ? new Date('2026-12-01') : new Date('2027-01-31'),
          package: {
            code: 'basic_appointments_delivery',
            name: 'Basic',
            includesAppointments: true,
            includesDelivery: true,
            maxOffers: 10,
            maxCoupons: 3,
            maxBanners: 0,
            maxStaff: 1,
            maxShopVideos: 3,
            priorityRanking: false,
            notifyFollowers: true,
            allInsights: true,
            whatsappCreditsMonthly: opts.allowance,
            plan: { code: 'basic' },
          },
        }),
      ),
    },
    shopWhatsapp: { update: jest.fn() },
    whatsappCreditEntry: { create: jest.fn() },
  };
  return tx;
}
const asTx = (tx: ReturnType<typeof fakeTx>) => tx as unknown as Prisma.TransactionClient;
const ref = { orderId: 'o1', messageId: 'm1' };

describe('WhatsApp credits (S-25)', () => {
  it('uses this month’s package credits first', async () => {
    const tx = fakeTx({ paid: 50, planMonth: MONTH, planUsed: 10, allowance: 100 });
    const taken = await takeCredit(asTx(tx), 's1', ref, NOW);
    expect(taken).toEqual({ source: 'plan', month: MONTH, left: 89 + 50 });
    expect(tx.shopWhatsapp.update).toHaveBeenCalledWith({
      where: { shopId: 's1' },
      data: { planMonth: MONTH, planUsed: 11 },
    });
    expect(tx.whatsappCreditEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: 'message',
        source: 'plan',
        credits: -1,
        ...ref,
      }) as object,
    });
  });

  it('a new month starts the package allowance again', async () => {
    const tx = fakeTx({ paid: 0, planMonth: '2026-11', planUsed: 100, allowance: 100 });
    const taken = await takeCredit(asTx(tx), 's1', ref, NOW);
    expect(taken).toMatchObject({ source: 'plan', left: 99 });
    expect(tx.shopWhatsapp.update).toHaveBeenCalledWith({
      where: { shopId: 's1' },
      data: { planMonth: MONTH, planUsed: 1 },
    });
  });

  it('then bought credits', async () => {
    const tx = fakeTx({ paid: 3, planMonth: MONTH, planUsed: 100, allowance: 100 });
    const taken = await takeCredit(asTx(tx), 's1', ref, NOW);
    expect(taken).toEqual({ source: 'paid', month: null, left: 2 });
    expect(tx.shopWhatsapp.update).toHaveBeenCalledWith({
      where: { shopId: 's1' },
      data: { paidCredits: 2 },
    });
  });

  it('no package credits without active Delivery', async () => {
    const tx = fakeTx({
      paid: 1,
      planMonth: null,
      planUsed: 0,
      allowance: 100,
      deliveryActive: false,
    });
    expect(await takeCredit(asTx(tx), 's1', ref, NOW)).toMatchObject({ source: 'paid' });
  });

  it('nothing left: null and nothing written', async () => {
    const tx = fakeTx({ paid: 0, planMonth: MONTH, planUsed: 100, allowance: 100 });
    expect(await takeCredit(asTx(tx), 's1', ref, NOW)).toBeNull();
    expect(tx.shopWhatsapp.update).not.toHaveBeenCalled();
    expect(tx.whatsappCreditEntry.create).not.toHaveBeenCalled();
  });

  it('locks the row (created on first use) before reading the balance', async () => {
    const tx = fakeTx({ paid: 0, planMonth: null, planUsed: 0, allowance: 5 });
    await takeCredit(asTx(tx), 's1', ref, NOW);
    expect(tx.$executeRaw).toHaveBeenCalled();
    const sql = (tx.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray])[0].join('?');
    expect(sql).toContain('FOR UPDATE');
  });

  describe('refunds', () => {
    const message = (source: 'plan' | 'paid' | null, month: string | null = MONTH) => ({
      id: 'm1',
      shopId: 's1',
      orderId: 'o1',
      creditSource: source,
      creditMonth: month,
    });

    it('a package credit comes back in the same month', async () => {
      const tx = fakeTx({ paid: 0, planMonth: MONTH, planUsed: 5, allowance: 100 });
      expect(await refundCredit(asTx(tx), message('plan'), NOW)).toBe(true);
      expect(tx.shopWhatsapp.update).toHaveBeenCalledWith({
        where: { shopId: 's1' },
        data: { planUsed: 4 },
      });
    });

    it('not after the month ended (the new allowance is full anyway)', async () => {
      const tx = fakeTx({ paid: 0, planMonth: MONTH, planUsed: 5, allowance: 100 });
      expect(await refundCredit(asTx(tx), message('plan', '2026-11'), NOW)).toBe(false);
      expect(tx.shopWhatsapp.update).not.toHaveBeenCalled();
    });

    it('a bought credit always comes back', async () => {
      const tx = fakeTx({ paid: 7, planMonth: MONTH, planUsed: 100, allowance: 100 });
      expect(await refundCredit(asTx(tx), message('paid', null), NOW)).toBe(true);
      expect(tx.shopWhatsapp.update).toHaveBeenCalledWith({
        where: { shopId: 's1' },
        data: { paidCredits: 8 },
      });
      expect(tx.whatsappCreditEntry.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          kind: 'refund',
          source: 'paid',
          credits: 1,
          paidBalanceAfter: 8,
        }) as object,
      });
    });

    it('a skipped message had no credit', async () => {
      const tx = fakeTx({ paid: 0, planMonth: null, planUsed: 0, allowance: 0 });
      expect(await refundCredit(asTx(tx), message(null), NOW)).toBe(false);
    });
  });

  it('adds bought credits and never lets an adjustment go below 0', async () => {
    const tx = fakeTx({ paid: 10, planMonth: null, planUsed: 0, allowance: 0 });
    expect(await addPaidCredits(asTx(tx), 's1', 100, { kind: 'recharge', paymentId: 'p1' })).toBe(
      110,
    );
    await expect(
      addPaidCredits(
        asTx(fakeTx({ paid: 10, planMonth: null, planUsed: 0, allowance: 0 })),
        's1',
        -11,
        {
          kind: 'adjustment',
        },
      ),
    ).rejects.toBeInstanceOf(AppError);
  });

  it('the view adds package credits left and bought ones', () => {
    expect(creditsView(100, { paidCredits: 40, planMonth: MONTH, planUsed: 30 }, NOW)).toEqual({
      planAllowance: 100,
      planUsed: 30,
      planLeft: 70,
      paid: 40,
      total: 110,
      month: MONTH,
    });
    expect(
      creditsView(100, { paidCredits: 0, planMonth: '2026-11', planUsed: 100 }, NOW),
    ).toMatchObject({ planUsed: 0, planLeft: 100 });
  });
});
