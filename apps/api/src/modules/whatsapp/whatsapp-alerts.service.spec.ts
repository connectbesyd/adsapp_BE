import type { Queue } from 'bullmq';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { WhatsappClient } from '../../infra/whatsapp/whatsapp.client';
import type { NotifierService } from '../notifications/notifier.service';
import { WhatsappAlertsService } from './whatsapp-alerts.service';
import * as credits from './whatsapp-credits';
import { WhatsappJob, type WhatsappSendJobData } from './whatsapp-jobs';

jest.mock('./whatsapp-credits', () => ({
  takeCredit: jest.fn(),
  refundCredit: jest.fn(),
}));
const takeCredit = credits.takeCredit as jest.Mock;
const refundCredit = credits.refundCredit as jest.Mock;

const NOW = new Date('2026-12-15T06:30:00Z');

describe('WhatsappAlertsService (S-25)', () => {
  let settings: { enabled: boolean; alertNumber: string | null; verifiedAt: Date | null } | null;
  let existing: { id: string } | null;
  let available: boolean;
  const db = {
    order: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          shopId: 's1',
          shop: { ownerId: 'owner1', whatsappAlerts: settings },
        }),
      ),
    },
    whatsappMessage: {
      findUnique: jest.fn(() => Promise.resolve(existing)),
      create: jest.fn(() => Promise.resolve({ id: 'm1' })),
      update: jest.fn(),
      updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
    },
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const queue = { add: jest.fn() };
  const notifier = { notify: jest.fn() };
  const client = {
    get available() {
      return available;
    },
  };
  const service = new WhatsappAlertsService(
    prisma as unknown as PrismaService,
    client as unknown as WhatsappClient,
    notifier as unknown as NotifierService,
    queue as unknown as Queue<WhatsappSendJobData>,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    available = true;
    existing = null;
    settings = { enabled: true, alertNumber: '+919876543210', verifiedAt: new Date('2026-12-01') };
    takeCredit.mockResolvedValue({ source: 'plan', month: '2026-12', left: 50 });
  });

  it('takes a credit and queues one send job per order', async () => {
    await service.orderPlaced('o1', NOW);
    expect(db.whatsappMessage.create).toHaveBeenCalledWith({
      data: { shopId: 's1', orderId: 'o1', kind: 'order_alert', toNumber: '+919876543210' },
      select: { id: true },
    });
    expect(takeCredit).toHaveBeenCalledWith(db, 's1', { orderId: 'o1', messageId: 'm1' }, NOW);
    expect(db.whatsappMessage.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { creditSource: 'plan', creditMonth: '2026-12' },
    });
    expect(queue.add).toHaveBeenCalledWith(
      WhatsappJob.SEND,
      { messageId: 'm1' },
      expect.objectContaining({ jobId: 'm1', attempts: 5 }),
    );
    expect(notifier.notify).not.toHaveBeenCalled();
  });

  it.each([
    ['alerts off', () => (settings = { ...settings!, enabled: false })],
    ['no verified number', () => (settings = { ...settings!, verifiedAt: null })],
    ['never set up', () => (settings = null)],
    ['already alerted for this order', () => (existing = { id: 'm0' })],
    ['WhatsApp not available', () => (available = false)],
  ])('sends nothing and charges nothing: %s', async (_name, arrange) => {
    arrange();
    await service.orderPlaced('o1', NOW);
    expect(takeCredit).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('no credits: recorded as skipped, nothing queued, the order is untouched', async () => {
    takeCredit.mockResolvedValue(null);
    await service.orderPlaced('o1', NOW);
    expect(db.whatsappMessage.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { status: 'skipped', error: 'No credits left' },
    });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it.each([
    [20, 'WhatsApp credits running low'],
    [0, 'WhatsApp credits used up'],
  ])('tells the owner when %i credits are left', async (left, title) => {
    takeCredit.mockResolvedValue({ source: 'paid', month: null, left });
    await service.orderPlaced('o1', NOW);
    expect(notifier.notify).toHaveBeenCalledWith([
      expect.objectContaining({ userId: 'owner1', title, link: '/shop/whatsapp' }),
    ]);
  });

  it('never throws: a failure must not fail the order', async () => {
    db.whatsappMessage.create.mockRejectedValueOnce(new Error('unique violation'));
    await expect(service.orderPlaced('o1', NOW)).resolves.toBeUndefined();
  });

  describe('markFailed', () => {
    const message = {
      id: 'm1',
      shopId: 's1',
      orderId: 'o1',
      creditSource: 'paid',
      creditMonth: null,
      toNumber: '+919876543210',
      order: { number: 10234n },
      shop: { ownerId: 'owner1' },
    };

    it('fails a queued or sent message once, gives the credit back and tells the owner', async () => {
      db.whatsappMessage.findUnique.mockResolvedValueOnce(message);
      refundCredit.mockResolvedValue(true);
      await service.markFailed({ id: 'm1' }, 'WhatsApp: not on WhatsApp', NOW);
      expect(db.whatsappMessage.updateMany).toHaveBeenCalledWith({
        where: { id: 'm1', status: { in: ['queued', 'sent'] } },
        data: { status: 'failed', error: 'WhatsApp: not on WhatsApp', failedAt: NOW },
      });
      expect(refundCredit).toHaveBeenCalledWith(db, message, NOW);
      expect(notifier.notify).toHaveBeenCalledWith([
        expect.objectContaining({
          userId: 'owner1',
          body: expect.stringContaining('its credit is back') as string,
        }),
      ]);
    });

    it('a repeat (or a delivered message) changes nothing', async () => {
      db.whatsappMessage.findUnique.mockResolvedValueOnce(message);
      db.whatsappMessage.updateMany.mockResolvedValueOnce({ count: 0 });
      await service.markFailed({ providerMessageId: 'wamid.1' }, 'x', NOW);
      expect(refundCredit).not.toHaveBeenCalled();
      expect(notifier.notify).not.toHaveBeenCalled();
    });
  });

  it('delivery updates only move forward', async () => {
    const at = new Date();
    await service.markStatus('wamid.1', 'delivered', at);
    expect(db.whatsappMessage.updateMany).toHaveBeenLastCalledWith({
      where: { providerMessageId: 'wamid.1', status: { in: ['queued', 'sent'] } },
      data: { status: 'delivered', deliveredAt: at },
    });
    await service.markStatus('wamid.1', 'read', at);
    expect(db.whatsappMessage.updateMany).toHaveBeenLastCalledWith({
      where: { providerMessageId: 'wamid.1', status: { in: ['queued', 'sent', 'delivered'] } },
      data: { status: 'read', readAt: at },
    });
  });
});
