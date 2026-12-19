import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';

export const phoneNotVerified = () =>
  new AppError(
    ErrorCode.PHONE_NOT_VERIFIED,
    'Verify your mobile number first. We send the code on WhatsApp.',
    HttpStatus.FORBIDDEN,
  );

/** The account's phone is verified when it has a phone and a time it was proved. */
export function hasVerifiedPhone(user: {
  phone: string | null;
  phoneVerifiedAt: Date | null;
}): boolean {
  return !!user.phone && !!user.phoneVerifiedAt;
}

/**
 * Placing an order, booking an appointment and posting or paying for an event
 * need a phone proved with a WhatsApp code (decided 16 Dec 2026), so a shop
 * or an event's visitors can always reach a real person. Claiming a coupon
 * needs one too (19 Dec 2026), so fake accounts can't empty a shop's coupons. Signing up with an
 * email (or Google) is enough for everything else; the phone is added and
 * verified from the profile (`/me/contact/otp` + `/me/contact/verify`).
 * Read fresh each time, never cached, so it counts the moment it is verified.
 */
export async function assertPhoneVerified(
  db: Pick<PrismaService, 'user'>,
  userId: string,
): Promise<void> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { phone: true, phoneVerifiedAt: true },
  });
  if (!user || !hasVerifiedPhone(user)) throw phoneNotVerified();
}
