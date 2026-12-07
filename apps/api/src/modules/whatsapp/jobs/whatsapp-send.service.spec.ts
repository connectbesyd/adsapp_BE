import type { PrismaService } from '../../../infra/prisma/prisma.service';
import { WhatsappApiError, type WhatsappClient } from '../../../infra/whatsapp/whatsapp.client';
import type { WhatsappAlertsService } from '../whatsapp-alerts.service';
import { WhatsappSendService } from './whatsapp-send.service';

describe('WhatsappSendService (S-25)', () => {
  let row: Record<string, unknown> | null;
  const prisma = {
    whatsappMessage: {
      findUnique: jest.fn(() => Promise.resolve(row)),
      updateMany: jest.fn(),
    },
  };
  const client = { sendOrderAlert: jest.fn() };
  const alerts = { markFailed: jest.fn() };
  const service = new WhatsappSendService(
    prisma as unknown as PrismaService,
    client as unknown as WhatsappClient,
    alerts as unknown as WhatsappAlertsService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    row = {
      id: 'm1',
      status: 'queued',
      toNumber: '+919876543210',
      order: {
        id: 'o1',
        number: 10234n,
        total: 64000,
        deliveryFee: 0,
        note: null,
        addressSnapshot: null,
        shop: { name: 'Rani Boutique' },
        items: [{ name: 'Kurti', quantity: 1, lineTotal: 64000 }],
      },
    };
  });

  it('sends once and records WhatsApp’s message id', async () => {
    client.sendOrderAlert.mockResolvedValue({ id: 'wamid.1' });
    expect(await service.run('m1', false)).toEqual({ sent: 'wamid.1' });
    expect(client.sendOrderAlert).toHaveBeenCalledWith(
      '+919876543210',
      expect.arrayContaining(['10234', 'Rani Boutique']),
      'o1',
    );
    expect(prisma.whatsappMessage.updateMany).toHaveBeenCalledWith({
      where: { id: 'm1', status: 'queued' },
      data: expect.objectContaining({ status: 'sent', providerMessageId: 'wamid.1' }) as object,
    });
  });

  it('a message no longer queued is not sent again (job retried after success)', async () => {
    row = { ...row, status: 'sent' };
    expect(await service.run('m1', false)).toEqual({ skipped: 'already sent' });
    expect(client.sendOrderAlert).not.toHaveBeenCalled();
  });

  it('a refused send fails at once and gives the credit back', async () => {
    client.sendOrderAlert.mockRejectedValue(new WhatsappApiError('WhatsApp: bad number', true));
    expect(await service.run('m1', false)).toEqual({ failed: 'WhatsApp: bad number' });
    expect(alerts.markFailed).toHaveBeenCalledWith({ id: 'm1' }, 'WhatsApp: bad number');
  });

  it('a passing error is retried, until the last try', async () => {
    client.sendOrderAlert.mockRejectedValue(new WhatsappApiError('WhatsApp: HTTP 503', false));
    await expect(service.run('m1', false)).rejects.toThrow('HTTP 503');
    expect(alerts.markFailed).not.toHaveBeenCalled();
    expect(await service.run('m1', true)).toEqual({ failed: 'WhatsApp: HTTP 503' });
    expect(alerts.markFailed).toHaveBeenCalledTimes(1);
  });
});
