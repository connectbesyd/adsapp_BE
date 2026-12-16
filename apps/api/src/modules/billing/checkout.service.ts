import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type Checkout, ErrorCode, QUEUE_PACK_SIZE, withGst } from '@adsapp/shared';
import type Redis from 'ioredis';
import { AppError } from '../../common/errors/app-error';
import type { Package } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { REDIS } from '../../infra/redis/redis.module';
import { fromUnix } from './billing-rules';
import { RazorpayClient } from './razorpay.client';
import { RemoteCancelService } from './remote-cancel.service';
import { SubscriptionEventsService } from './subscription-events.service';

/** Monthly renewals before a subscription completes (10 years; renews until cancelled). */
const TOTAL_CYCLES = 120;
/** Longer than the Razorpay calls of one checkout (15 s timeout each). */
const LOCK_SECONDS = 60;
/** Deletes the lock only if it is still ours. */
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;
/** Razorpay statuses after which nothing can be charged any more. */
const ENDED = new Set(['cancelled', 'completed', 'expired']);

export interface StartInput {
  planId: string;
  packageId: string | null;
  /** Extra appointment queue packs bought with the package. */
  queuePacks: number;
  amount: number;
  razorpayPlanId: string;
  description: string;
  notes: Record<string, string>;
  /** First charge at this time (a downgrade or a resume); immediate when absent or near. */
  startAt?: Date;
}

/**
 * Opening a Razorpay checkout (S-04) safely (audit B1):
 *  - one checkout at a time per shop (`locked`), so a double click can't
 *    open two subscriptions that could both be paid;
 *  - before an earlier unfinished checkout is dropped, Razorpay is asked
 *    about it: paid after all → it is switched on and no new checkout opens
 *    (CHECKOUT_ALREADY_PAID); authorised for a later start → kept as
 *    scheduled; otherwise cancelled at Razorpay (retried if that fails), so
 *    its payment link can't be paid later.
 */
@Injectable()
export class CheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly events: SubscriptionEventsService,
    private readonly remoteCancel: RemoteCancelService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Runs `fn` holding the shop's checkout lock (Valkey); a second one meanwhile gets CHECKOUT_IN_PROGRESS. */
  async locked<T>(shopId: string, fn: () => Promise<T>): Promise<T> {
    const key = `billing:checkout:${shopId}`;
    const token = randomUUID();
    const claimed = await this.redis.set(key, token, 'EX', LOCK_SECONDS, 'NX');
    if (!claimed) {
      throw new AppError(
        ErrorCode.CHECKOUT_IN_PROGRESS,
        'A payment is already being set up. Wait a moment and try again.',
        HttpStatus.CONFLICT,
      );
    }
    try {
      return await fn();
    } finally {
      await this.redis.eval(RELEASE, 1, key, token);
    }
  }

  /** Creates our row, then the Razorpay subscription carrying our id in its notes. Call inside `locked`. */
  async start(shopId: string, s: StartInput): Promise<Checkout> {
    await this.dropUnfinished(shopId);
    const row = await this.prisma.subscription.create({
      data: {
        shopId,
        kind: 'plan',
        planId: s.planId,
        packageId: s.packageId,
        queuePacks: s.queuePacks,
        amount: s.amount,
        razorpayPlanId: s.razorpayPlanId,
      },
      select: { id: true },
    });
    try {
      const remote = await this.razorpay.createSubscription({
        planId: s.razorpayPlanId,
        totalCount: TOTAL_CYCLES,
        notes: { shopId, subscriptionId: row.id, kind: 'plan', ...s.notes },
        startAt:
          s.startAt && s.startAt.getTime() > Date.now() + 60_000
            ? Math.floor(s.startAt.getTime() / 1000)
            : undefined,
      });
      await this.prisma.subscription.update({
        where: { id: row.id },
        data: { razorpaySubscriptionId: remote.id },
      });
      return {
        subscriptionId: row.id,
        razorpaySubscriptionId: remote.id,
        keyId: this.razorpay.keyId!,
        amount: s.amount,
        description: s.description,
        shortUrl: remote.short_url ?? null,
      };
    } catch (error) {
      await this.prisma.subscription.update({ where: { id: row.id }, data: { status: 'expired' } });
      throw error;
    }
  }

  /**
   * The Razorpay plan of a package with extra queue packs at a monthly
   * `amount` (incl. GST). One per package, pack count and amount, made on
   * first use and kept in `razorpay_plans`; a price change gives a new key.
   * Without packs it is the package's own plan.
   */
  async razorpayPlanWithPacks(pkg: Package, queuePacks: number, amount: number): Promise<string> {
    if (queuePacks === 0) return this.razorpayPlanFor(pkg);
    const key = `${pkg.id}:${queuePacks}:${amount}`;
    const stored = await this.prisma.razorpayPlan.findUnique({ where: { key } });
    if (stored) return stored.razorpayPlanId;
    const created = await this.razorpay.createPlan({
      name: `Adsapp ${pkg.name} + ${queuePacks * QUEUE_PACK_SIZE} queues`,
      amount,
      notes: { packageCode: pkg.code, queuePacks: String(queuePacks) },
    });
    // Two checkouts at once may both make one: the first stored wins.
    const row = await this.prisma.razorpayPlan.upsert({
      where: { key },
      create: { key, razorpayPlanId: created.id },
      update: {},
    });
    return row.razorpayPlanId;
  }

  /** The package's Razorpay plan; made on first use, and again after a price change (A-09). */
  async razorpayPlanFor(pkg: Package): Promise<string> {
    if (pkg.razorpayPlanId) return pkg.razorpayPlanId;
    const created = await this.razorpay.createPlan({
      name: `Adsapp ${pkg.name}`,
      amount: withGst(pkg.priceMonthly),
      notes: { packageCode: pkg.code },
    });
    const { count } = await this.prisma.package.updateMany({
      where: { id: pkg.id, razorpayPlanId: null, priceMonthly: pkg.priceMonthly },
      data: { razorpayPlanId: created.id },
    });
    if (count === 1) return created.id;
    // Someone else stored one meanwhile (or the price changed): use the stored one.
    const fresh = await this.prisma.package.findUniqueOrThrow({ where: { id: pkg.id } });
    return fresh.razorpayPlanId ?? created.id;
  }

  /**
   * Earlier checkouts never confirmed here (scheduled packages are kept).
   * Razorpay is asked about each one first: a dropped checkout must not be
   * payable later through its link (B1).
   */
  private async dropUnfinished(shopId: string): Promise<void> {
    const pending = await this.prisma.subscription.findMany({
      where: { shopId, kind: 'plan', status: 'pending', startsAt: null },
      select: { id: true, razorpaySubscriptionId: true, package: { select: { code: true } } },
    });
    for (const p of pending) {
      if (p.razorpaySubscriptionId) {
        // Throws if Razorpay is down: a new checkout couldn't be opened either.
        const remote = await this.razorpay.fetchSubscription(p.razorpaySubscriptionId);
        if (remote.status === 'active') {
          await this.events.activate(
            p.id,
            { start: fromUnix(remote.current_start), end: fromUnix(remote.current_end) },
            null,
          );
          throw new AppError(
            ErrorCode.CHECKOUT_ALREADY_PAID,
            'Your earlier payment went through, so that package is now active. Check Plan & billing before buying again.',
            HttpStatus.CONFLICT,
            { package: p.package?.code ?? null },
          );
        }
        if (remote.status === 'authenticated') {
          // Finished for a later start, but the confirmation never reached us: keep it.
          await this.events.markScheduled(p.id, fromUnix(remote.start_at));
          const kept = await this.prisma.subscription.findUnique({
            where: { id: p.id },
            select: { startsAt: true },
          });
          if (kept?.startsAt) continue;
        }
        if (!ENDED.has(remote.status)) {
          await this.remoteCancel.cancel(p.razorpaySubscriptionId, false);
        }
      }
      await this.prisma.subscription.update({
        where: { id: p.id },
        data: { status: 'cancelled', cancelledAt: new Date() },
      });
    }
  }
}
