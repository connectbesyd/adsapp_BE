import type { ConfigService } from '@nestjs/config';
import type { SettingsService } from '../../common/settings/settings.service';
import type { Env } from '../../config/env.schema';
import type { MailService } from '../../infra/mail/mail.module';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { InvoiceService } from './invoice.service';

describe('InvoiceService: the buyer is frozen when the payment is paid', () => {
  let shop: Record<string, unknown>;
  let payment: Record<string, unknown> | null;
  const db = {
    shop: { findUniqueOrThrow: jest.fn(() => Promise.resolve(shop)) },
    pincode: {
      findMany: jest.fn(({ where }: { where: { pincode: { in: string[] } } }) =>
        Promise.resolve(
          [
            { pincode: '682030', name: 'Kakkanad', district: 'Ernakulam', state: 'Kerala' },
            { pincode: '641001', name: 'Coimbatore', district: 'Coimbatore', state: 'Tamil Nadu' },
          ].filter((p) => where.pincode.in.includes(p.pincode)),
        ),
      ),
    },
    payment: {
      findFirst: jest.fn(() => Promise.resolve(payment)),
      findUnique: jest.fn(() => Promise.resolve(payment)),
    },
  };
  const mail = { send: jest.fn() };
  const env: Partial<Env> = { INVOICE_SELLER_NAME: 'Adsapp', INVOICE_SELLER_STATE: 'Kerala' };
  const service = new InvoiceService(
    db as unknown as PrismaService,
    {} as SettingsService,
    mail as unknown as MailService,
    { get: (key: keyof Env) => env[key] } as unknown as ConfigService<Env, true>,
  );

  const paid = (over: Record<string, unknown> = {}) => ({
    id: 'p1',
    purpose: 'subscription',
    amount: 11800,
    gstAmount: 1800,
    refundedAmount: 0,
    method: 'upi',
    razorpayPaymentId: 'pay_1',
    invoiceNumber: 'ADS/26-27/000001',
    paidAt: new Date('2026-12-08T06:00:00Z'),
    periodStart: null,
    periodEnd: null,
    whatsappCredits: null,
    placeOfSupply: 'Kerala',
    buyerName: 'Ravi Fancy Store',
    buyerContact: 'Ravi',
    buyerAddress: 'Seaport-Airport Road, Kakkanad, Ernakulam, 682030',
    subscription: { kind: 'plan', plan: { name: 'Pro' }, package: null },
    // The shop as it is today: renamed and moved to Tamil Nadu after the payment.
    shop: {
      name: 'Ravi Mega Mart',
      addressLine: 'Avinashi Road',
      pincode: '641001',
      owner: { name: 'Ravi K', email: 'ravi@example.com', phone: null },
    },
    user: null,
    event: null,
    ...over,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    shop = {
      name: 'Ravi Fancy Store',
      addressLine: 'Seaport-Airport Road',
      pincode: '682030',
      owner: { name: 'Ravi' },
    };
  });

  it("takes the shop's name, owner, address and pincode state as the buyer", async () => {
    await expect(service.buyer(db as never, 's1')).resolves.toEqual({
      buyerName: 'Ravi Fancy Store',
      buyerContact: 'Ravi',
      buyerAddress: 'Seaport-Airport Road, Kakkanad, Ernakulam, 682030',
      placeOfSupply: 'Kerala',
    });
  });

  it('leaves out what the shop does not have', async () => {
    shop = { name: 'New Shop', addressLine: null, pincode: null, owner: { name: null } };
    await expect(service.buyer(db as never, 's1')).resolves.toEqual({
      buyerName: 'New Shop',
      buyerContact: null,
      buyerAddress: null,
      placeOfSupply: null,
    });
  });

  it('renders the frozen buyer, not the shop as it is now', async () => {
    payment = paid();
    const html = await service.html('s1', 'p1');
    expect(html).toContain('Ravi Fancy Store');
    expect(html).toContain('Seaport-Airport Road, Kakkanad, Ernakulam, 682030');
    expect(html).toContain('Place of supply: Kerala');
    expect(html).toContain('CGST @ 9%');
    expect(html).not.toContain('Ravi Mega Mart');
    expect(html).not.toContain('Tamil Nadu');
    expect(db.pincode.findMany).not.toHaveBeenCalled();
  });

  it('charges IGST when the frozen place of supply is another state', async () => {
    payment = paid({ placeOfSupply: 'Tamil Nadu' });
    const html = await service.html('s1', 'p1');
    expect(html).toContain('IGST @ 18%');
    expect(html).not.toContain('CGST');
  });

  it('falls back to the shop as it is now for a payment without a stored buyer', async () => {
    payment = paid({ buyerName: null, buyerContact: null, buyerAddress: null, placeOfSupply: null });
    const html = await service.html('s1', 'p1');
    expect(html).toContain('Ravi Mega Mart');
    expect(html).toContain('Avinashi Road, Coimbatore, Coimbatore, 641001');
    expect(html).toContain('IGST @ 18%');
  });

  it('emails the frozen invoice to the owner', async () => {
    payment = paid();
    await service.email('p1');
    expect(mail.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ravi@example.com',
        html: expect.stringContaining('Ravi Fancy Store') as unknown,
      }),
    );
  });
});
