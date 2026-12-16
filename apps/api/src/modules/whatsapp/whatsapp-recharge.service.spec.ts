import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { InvoiceService } from '../billing/invoice.service';
import { OrderPaymentsService } from '../billing/order-payments.service';
import type { RazorpayClient, RazorpayPayment } from '../billing/razorpay.client';
import type { NotifierService } from '../notifications/notifier.service';
import * as credits from './whatsapp-credits';
import { WhatsappRechargeService } from './whatsapp-recharge.service';
import type { WhatsappSettingsService } from './whatsapp-settings.service';

jest.mock('./whatsapp-credits', () => ({ addPaidCredits: jest.fn(() => Promise.resolve(600)) }));
const addPaidCredits = credits.addPaidCredits as jest.Mock;

describe('WhatsappRechargeService (S-25, rule 11)', () => {
  let paymentRow: { status: string; amount: number; shop_id: string; whatsapp_credits: number }[];
  let pack: Record<string, unknown> | null;
  const db = {
    $queryRaw: jest.fn(() => Promise.resolve(paymentRow)),
    payment: {
      update: jest.fn(),
      create: jest.fn(() => Promise.resolve({ id: 'p1' })),
      findFirst: jest.fn(() => Promise.resolve(null)),
    },
    shop: { findUniqueOrThrow: jest.fn(() => Promise.resolve({ ownerId: 'owner1' })) },
    whatsappPack: { findUnique: jest.fn(() => Promise.resolve(pack)) },
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const razorpay = {
    enabled: true,
    keyId: 'rzp_test',
    createOrder: jest.fn(() => Promise.resolve({ id: 'order_1' })),
  };
  const invoices = {
    nextNumber: jest.fn(() => Promise.resolve('ADS/26-27/0001')),
    buyer: jest.fn(() =>
      Promise.resolve({
        buyerName: 'Ravi Stores',
        buyerContact: 'Ravi',
        buyerAddress: 'MG Road, 682001',
        placeOfSupply: 'Kerala',
      }),
    ),
    email: jest.fn(),
  };
  const notifier = { notify: jest.fn() };
  const service = new WhatsappRechargeService(
    prisma as unknown as PrismaService,
    razorpay as unknown as RazorpayClient,
    new OrderPaymentsService(
      prisma as unknown as PrismaService,
      razorpay as unknown as RazorpayClient,
      invoices as unknown as InvoiceService,
    ),
    invoices as unknown as InvoiceService,
    notifier as unknown as NotifierService,
    {} as WhatsappSettingsService,
  );
  const remote = {
    id: 'pay_1',
    amount: 59000,
    created_at: 1_765_780_000,
    method: 'upi',
  } as RazorpayPayment;

  beforeEach(() => {
    jest.clearAllMocks();
    paymentRow = [{ status: 'created', amount: 59000, shop_id: 's1', whatsapp_credits: 500 }];
    pack = { id: 'pk1', code: 'wa_500', credits: 500, price: 50000, isActive: true };
  });

  it('checkout charges the pack’s price + GST read now, and freezes its credits', async () => {
    const ticket = await service.checkout('s1', 'wa_500');
    expect(db.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        shopId: 's1',
        purpose: 'whatsapp_recharge',
        whatsappPackId: 'pk1',
        whatsappCredits: 500,
        amount: 59000,
      }) as object,
      select: { id: true },
    });
    expect(ticket).toMatchObject({ razorpayOrderId: 'order_1', amount: 59000, credits: 500 });
  });

  it.each([
    ['no price yet', { price: 0 }],
    ['switched off', { isActive: false }],
  ])('a pack that is not on sale can’t be bought: %s', async (_n, over) => {
    pack = { ...pack, ...over };
    await expect(service.checkout('s1', 'wa_500')).rejects.toMatchObject({
      code: 'WHATSAPP_PACK_UNAVAILABLE',
    });
  });

  it('settling marks the payment paid with an invoice and adds the credits once', async () => {
    await service.settle('p1', remote);
    expect(db.payment.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: expect.objectContaining({
        status: 'paid',
        invoiceNumber: 'ADS/26-27/0001',
        buyerName: 'Ravi Stores',
        placeOfSupply: 'Kerala',
      }) as object,
    });
    expect(addPaidCredits).toHaveBeenCalledWith(db, 's1', 500, {
      kind: 'recharge',
      paymentId: 'p1',
    });
    expect(invoices.email).toHaveBeenCalledWith('p1');
    expect(notifier.notify).toHaveBeenCalledTimes(1);

    // Verify and the webhook both settle: the second sees it paid.
    paymentRow = [{ ...paymentRow[0]!, status: 'paid' }];
    await service.settle('p1', remote);
    expect(addPaidCredits).toHaveBeenCalledTimes(1);
  });

  it('a different amount than charged is never credited', async () => {
    await expect(service.settle('p1', { ...remote, amount: 100 })).rejects.toThrow(
      'expected 59000',
    );
    expect(addPaidCredits).not.toHaveBeenCalled();
  });
});
