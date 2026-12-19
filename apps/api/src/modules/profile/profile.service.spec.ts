import { deleteConfirmText, ErrorCode } from '@adsapp/shared';
import { Prisma } from '../../generated/prisma/client';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { argOf } from '../../testing/mock-args';
import type { OtpService } from '../auth/otp/otp.service';
import type { TokenService } from '../auth/tokens/token.service';
import type { CodeSignupsService } from '../coins/code-signups.service';
import { ProfileService } from './profile.service';

const PHONE = '+919000000002';
/** A unique violation as the pg driver adapter reports it. */
const uniqueViolation = (index: string) =>
  new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
    meta: {
      driverAdapterError: { cause: { kind: 'UniqueConstraintViolation', constraint: { index } } },
    },
  });

describe('ProfileService (U-18, U-20)', () => {
  let byContact: { id: string; role?: string } | null;
  let me: {
    name: string | null;
    phone: string | null;
    email: string | null;
    shop: { id: string } | null;
  };
  let ownShop: { id: string } | null;
  const db = {
    user: {
      findUnique: jest.fn(() => Promise.resolve(byContact)),
      findUniqueOrThrow: jest.fn(() => Promise.resolve(me)),
      update: jest.fn().mockResolvedValue({
        id: 'u1',
        name: null,
        phone: PHONE,
        phoneVerifiedAt: new Date(),
        email: null,
        emailVerifiedAt: null,
        role: 'user',
        notifyOffers: true,
        googleSub: null,
        createdAt: new Date(),
      }),
    },
    shop: { findUnique: jest.fn(() => Promise.resolve(ownShop)) },
    follow: { deleteMany: jest.fn() },
    offerLike: { deleteMany: jest.fn() },
    eventLike: { deleteMany: jest.fn() },
    eventGoing: { deleteMany: jest.fn() },
    savedOffer: { deleteMany: jest.fn() },
    savedShop: { deleteMany: jest.fn() },
    localEvent: { deleteMany: jest.fn() },
    address: { deleteMany: jest.fn() },
    pushSubscription: { deleteMany: jest.fn() },
    notification: { deleteMany: jest.fn() },
    shopStaff: { deleteMany: jest.fn() },
    couponClaim: { updateMany: jest.fn() },
    order: { updateMany: jest.fn() },
    appointment: { updateMany: jest.fn() },
    creatorVideo: { deleteMany: jest.fn() },
    creatorApplication: { updateMany: jest.fn() },
    creatorCode: { updateMany: jest.fn() },
    creatorProfile: { updateMany: jest.fn() },
    coinTransaction: { deleteMany: jest.fn() },
    codeSignup: { updateMany: jest.fn() },
    $executeRaw: jest.fn(),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const sent = { expiresIn: 300, resendIn: 30 };
  const otp = {
    send: jest.fn().mockResolvedValue(sent),
    sendDecoy: jest.fn().mockResolvedValue(sent),
    verify: jest.fn(),
    assertCanSend: jest.fn(),
  };
  const tokens = { revokeAllForUser: jest.fn() };
  const codeSignups = {
    creditIfReady: jest.fn().mockResolvedValue(null),
    afterPhoneVerified: jest.fn(),
  };
  const service = new ProfileService(
    prisma as unknown as PrismaService,
    otp as unknown as OtpService,
    tokens as unknown as TokenService,
    { consumePerIp: jest.fn() } as unknown as RateLimitService,
    codeSignups as unknown as CodeSignupsService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    byContact = null;
    me = { name: 'Rahul K', phone: PHONE, email: 'a@example.com', shop: null };
    ownShop = null;
  });

  it("won't send a code for a phone or email of another account", async () => {
    byContact = { id: 'someone-else' };
    await expect(
      errorCode(service.sendContactCode('u1', { channel: 'whatsapp', phone: PHONE }, null)),
    ).resolves.toBe(ErrorCode.PHONE_IN_USE);
    await expect(
      errorCode(service.sendContactCode('u1', { channel: 'email', email: 'b@example.com' }, null)),
    ).resolves.toBe(ErrorCode.EMAIL_IN_USE);
    expect(otp.send).not.toHaveBeenCalled();
  });

  it("answers an admin's email as if free, but sends no code (hides admin accounts)", async () => {
    byContact = { id: 'a1', role: 'manager' };
    const email = { channel: 'email' as const, email: 'ravi@example.com' };
    await expect(service.sendContactCode('u1', email, null)).resolves.toEqual(sent);
    expect(otp.send).not.toHaveBeenCalled();
    expect(otp.sendDecoy).toHaveBeenCalledWith({
      purpose: 'contact_change',
      channel: 'email',
      to: 'ravi@example.com',
    });
    // Even with a code, it never moves to this account.
    await expect(errorCode(service.verifyContact('u1', email, '123456'))).resolves.toBe(
      ErrorCode.EMAIL_IN_USE,
    );
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('changes the phone only after the code sent to the new phone', async () => {
    await service.verifyContact('u1', { channel: 'whatsapp', phone: PHONE }, '123456');
    expect(otp.verify).toHaveBeenCalledWith(
      { purpose: 'contact_change', channel: 'whatsapp', to: PHONE },
      '123456',
    );
    expect(argOf(db.user.update)).toMatchObject({
      where: { id: 'u1' },
      data: { phone: PHONE, phoneVerifiedAt: expect.any(Date) as unknown },
    });
  });

  it('phone-hash race (N6): retries once, the phone is verified and the bonus refused', async () => {
    codeSignups.creditIfReady
      .mockRejectedValueOnce(uniqueViolation('code_signups_phone_hash_key'))
      .mockResolvedValueOnce('refused');
    await expect(
      service.verifyContact('u1', { channel: 'whatsapp', phone: PHONE }, '123456'),
    ).resolves.toMatchObject({ phone: PHONE });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(codeSignups.afterPhoneVerified).toHaveBeenCalledWith('u1', 'refused');
  });

  it("another account's phone (users index) is still PHONE_IN_USE, without a retry", async () => {
    db.user.update.mockRejectedValueOnce(uniqueViolation('users_phone_key'));
    await expect(
      errorCode(service.verifyContact('u1', { channel: 'whatsapp', phone: PHONE }, '123456')),
    ).resolves.toBe(ErrorCode.PHONE_IN_USE);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('blocks deleting the account of a shop owner', async () => {
    me = { ...me, shop: { id: 's1' } };
    await expect(
      errorCode(service.sendDeleteCode('u1', 'whatsapp', 'delete Rahul K', null)),
    ).resolves.toBe(ErrorCode.ACCOUNT_DELETE_BLOCKED);
    expect(otp.send).not.toHaveBeenCalled();
  });

  it('needs a contact to send the delete code to', async () => {
    me = { ...me, email: null };
    await expect(
      errorCode(service.sendDeleteCode('u1', 'email', 'delete Rahul K', null)),
    ).resolves.toBe(ErrorCode.CONTACT_MISSING);
  });

  it('needs "delete <name>" typed before a code is sent or checked', async () => {
    await expect(errorCode(service.sendDeleteCode('u1', 'whatsapp', 'delete', null))).resolves.toBe(
      ErrorCode.VALIDATION_FAILED,
    );
    expect(otp.send).not.toHaveBeenCalled();
    await expect(
      errorCode(service.deleteAccount('u1', 'whatsapp', '123456', 'delete Someone')),
    ).resolves.toBe(ErrorCode.VALIDATION_FAILED);
    expect(otp.verify).not.toHaveBeenCalled();
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('uses the phone or email when the account has no name', async () => {
    expect(deleteConfirmText({ name: null, phone: PHONE, email: null })).toBe(`delete ${PHONE}`);
    expect(deleteConfirmText({ name: ' ', phone: null, email: 'a@example.com' })).toBe(
      'delete a@example.com',
    );
    me = { ...me, name: null };
    await service.sendDeleteCode('u1', 'whatsapp', `delete ${PHONE}`, null);
    expect(otp.send).toHaveBeenCalled();
  });

  it('deletes personal data, keeps an anonymous row and logs out everywhere', async () => {
    await service.deleteAccount('u1', 'whatsapp', '123456', '  DELETE  rahul k ');
    expect(otp.verify).toHaveBeenCalledWith(
      { purpose: 'account_delete', channel: 'whatsapp', to: PHONE },
      '123456',
    );
    for (const table of [
      db.follow,
      db.address,
      db.pushSubscription,
      db.notification,
      db.shopStaff,
    ]) {
      expect(table.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
    }
    expect(db.$executeRaw).toHaveBeenCalled(); // follower counts go down
    expect(db.savedOffer.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
    expect(db.savedShop.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
    expect(db.couponClaim.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', status: 'issued' },
      data: { status: 'expired' },
    });
    // The address and phone copied onto past orders are cleared too (rule 13).
    expect(argOf(db.order.updateMany)).toMatchObject({
      where: { userId: 'u1' },
      data: { note: null },
    });
    // Upcoming tokens are cancelled; every booking loses the name and phone.
    expect(db.appointment.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1' },
      data: { customerName: 'Deleted user', customerPhone: null },
    });
    expect(db.appointment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'cancelled' }) as unknown,
      }),
    );
    expect(argOf(db.user.update)).toMatchObject({
      data: { name: null, phone: null, email: null, googleSub: null, status: 'deleted' },
    });
    expect(tokens.revokeAllForUser).toHaveBeenCalledWith('u1');
  });
});
