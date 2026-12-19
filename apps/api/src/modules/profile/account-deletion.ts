import { Prisma } from '../../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/**
 * Removes an account's personal data (U-20, rule 13, DPDP Act 2023), inside
 * the caller's transaction. Follows, likes, "I'm going" marks, saved offers and shops, events, saved locations, push tokens,
 * notifications and staff access are deleted; unused coupons expire; the
 * address and contact copied onto past orders, and order notes, are cleared;
 * upcoming appointment tokens are cancelled and every booking's name and
 * phone are cleared; their videos are deleted; a creator approval ends and its
 * code stops (screenshots are deleted by the nightly job); coins go; a creator
 * code sign-up is unlinked but keeps its phone hash (one bonus per phone, ever);
 * name, phone, email and Google link are cleared. An anonymous `deleted` row
 * stays, so shops' coupon and order counts stay right. The caller checks
 * that it isn't a shop owner and ends the sessions afterwards.
 */
export async function anonymizeUser(tx: Tx, userId: string, now = new Date()): Promise<void> {
  await tx.$executeRaw`
    UPDATE shops SET follower_count = GREATEST(follower_count - 1, 0)
    WHERE id IN (SELECT shop_id FROM follows WHERE user_id = ${userId}::uuid)`;
  await tx.follow.deleteMany({ where: { userId } });
  // Likes go too (U-29), and each liked offer's count drops with them.
  await tx.$executeRaw`
    UPDATE offers SET like_count = GREATEST(like_count - 1, 0)
    WHERE id IN (SELECT offer_id FROM offer_likes WHERE user_id = ${userId}::uuid)`;
  await tx.offerLike.deleteMany({ where: { userId } });
  await tx.$executeRaw`
    UPDATE local_events SET like_count = GREATEST(like_count - 1, 0)
    WHERE id IN (SELECT event_id FROM event_likes WHERE user_id = ${userId}::uuid)`;
  await tx.eventLike.deleteMany({ where: { userId } });
  // "I'm going" too, and each event's going count drops with it.
  await tx.$executeRaw`
    UPDATE local_events SET going_count = GREATEST(going_count - 1, 0)
    WHERE id IN (SELECT event_id FROM event_goings WHERE user_id = ${userId}::uuid)`;
  await tx.eventGoing.deleteMany({ where: { userId } });
  // Saved offers and shops (U-39) are private and simply go.
  await tx.savedOffer.deleteMany({ where: { userId } });
  await tx.savedShop.deleteMany({ where: { userId } });
  // Their events go (U-32); payment records stay for GST, unlinked from the event.
  await tx.localEvent.deleteMany({ where: { userId } });
  await tx.address.deleteMany({ where: { userId } });
  await tx.pushSubscription.deleteMany({ where: { userId } });
  await tx.notification.deleteMany({ where: { userId } });
  await tx.shopStaff.deleteMany({ where: { userId } });
  await tx.couponClaim.updateMany({
    where: { userId, status: 'issued' },
    data: { status: 'expired' },
  });
  await tx.order.updateMany({
    where: { userId },
    data: { addressSnapshot: Prisma.DbNull, note: null },
  });
  await tx.appointment.updateMany({
    where: { userId, status: { in: ['pending', 'confirmed'] }, expectedAt: { gt: now } },
    data: { status: 'cancelled', cancelledBy: 'system', statusReason: 'Account deleted' },
  });
  await tx.appointment.updateMany({
    where: { userId },
    data: { customerName: 'Deleted user', customerPhone: null },
  });
  await tx.creatorVideo.deleteMany({ where: { userId } });
  await tx.creatorApplication.updateMany({
    where: { userId, status: 'pending' },
    data: { status: 'withdrawn', reviewedAt: now },
  });
  await tx.creatorCode.updateMany({
    where: { creatorId: userId, status: 'active' },
    data: { status: 'off' },
  });
  await tx.creatorProfile.updateMany({
    where: { userId },
    data: { status: 'deleted', channelHandle: null, channelUrl: null, bio: '' },
  });
  await tx.coinTransaction.deleteMany({ where: { userId } });
  await tx.codeSignup.updateMany({ where: { userId }, data: { userId: null } });
  await tx.user.update({
    where: { id: userId },
    data: {
      name: null,
      phone: null,
      phoneVerifiedAt: null,
      email: null,
      emailVerifiedAt: null,
      googleSub: null,
      role: 'user',
      status: 'deleted',
      deletedAt: now,
      coinBalance: 0,
    },
  });
}
