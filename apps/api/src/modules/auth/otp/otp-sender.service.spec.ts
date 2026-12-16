import { ErrorCode } from '@adsapp/shared';
import { AppError } from '../../../common/errors/app-error';
import type { MailService } from '../../../infra/mail/mail.module';
import { WhatsappApiError, type WhatsappClient } from '../../../infra/whatsapp/whatsapp.client';
import { OtpSender } from './otp-sender.service';
import type { OtpTarget } from './otp.service';

const phone: OtpTarget = { purpose: 'login', channel: 'whatsapp', to: '+919876543210' };

function make(available = true) {
  const mail = { send: jest.fn() };
  const whatsapp = { available, sendCode: jest.fn().mockResolvedValue({ id: 'wamid.x' }) };
  const sender = new OtpSender(
    mail as unknown as MailService,
    whatsapp as unknown as WhatsappClient,
  );
  return { sender, mail, whatsapp };
}

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof AppError ? error.code : error;
  }
  return null;
};

describe('OtpSender', () => {
  it('sends phone codes by WhatsApp and email codes by email', async () => {
    const { sender, mail, whatsapp } = make();
    await sender.deliver(phone, '123456');
    expect(whatsapp.sendCode).toHaveBeenCalledWith('+919876543210', '123456');
    await sender.deliver({ purpose: 'login', channel: 'email', to: 'a@b.in' }, '654321');
    expect(mail.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'a@b.in' }));
    expect(whatsapp.sendCode).toHaveBeenCalledTimes(1);
  });

  it('refuses phone codes while WhatsApp is unavailable; email is never blocked', () => {
    const { sender } = make(false);
    expect(codeOf(() => sender.assertAvailable('whatsapp'))).toBe(ErrorCode.WHATSAPP_UNAVAILABLE);
    expect(codeOf(() => sender.assertAvailable('email'))).toBeNull();
  });

  it('blames the number only when WhatsApp says it cannot reach it', async () => {
    const { sender, whatsapp } = make();
    whatsapp.sendCode.mockRejectedValueOnce(new WhatsappApiError('undeliverable', true, 131026));
    await expect(sender.deliver(phone, '123456')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    whatsapp.sendCode.mockRejectedValueOnce(new WhatsappApiError('bad template', true, 132001));
    await expect(sender.deliver(phone, '123456')).rejects.toMatchObject({
      code: ErrorCode.WHATSAPP_UNAVAILABLE,
    });

    whatsapp.sendCode.mockRejectedValueOnce(new WhatsappApiError('timeout', false));
    await expect(sender.deliver(phone, '123456')).rejects.toMatchObject({
      code: ErrorCode.WHATSAPP_UNAVAILABLE,
    });
  });
});
