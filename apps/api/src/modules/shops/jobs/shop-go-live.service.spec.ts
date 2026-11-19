import type { MailService } from '../../../infra/mail/mail.module';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import { ShopGoLiveService } from './shop-go-live.service';

describe('ShopGoLiveService (rule 3)', () => {
  const shop = { updateMany: jest.fn(), findUniqueOrThrow: jest.fn() };
  const notification = { create: jest.fn() };
  const tx = { shop, notification };
  const prisma = { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)) };
  const mail = { send: jest.fn() };
  const service = new ShopGoLiveService(
    prisma as unknown as PrismaService,
    mail as unknown as MailService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    shop.findUniqueOrThrow.mockResolvedValue({
      name: 'Ravi Stores',
      ownerId: 'u1',
      owner: { email: 'ravi@example.com' },
    });
    mail.send.mockResolvedValue(undefined);
  });

  it('sets a going_live shop live and tells the owner', async () => {
    shop.updateMany.mockResolvedValue({ count: 1 });
    await expect(service.run('s1')).resolves.toBe(true);

    expect(shop.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', status: 'going_live' },
      data: expect.objectContaining({ status: 'live' }) as unknown,
    });
    expect(notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: 'u1', shopId: 's1', type: 'shop_status' }) as unknown,
    });
    expect(mail.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'ravi@example.com' }));
  });

  it('does nothing if an admin paused or suspended the shop during the wait (or on a re-run)', async () => {
    shop.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.run('s1')).resolves.toBe(false);
    expect(notification.create).not.toHaveBeenCalled();
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('keeps the shop live when the email fails', async () => {
    shop.updateMany.mockResolvedValue({ count: 1 });
    mail.send.mockRejectedValue(new Error('smtp down'));
    await expect(service.run('s1')).resolves.toBe(true);
  });
});
