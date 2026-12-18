import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type Approval,
  type ApprovalList,
  type approvalQuerySchema,
  ErrorCode,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import type { RequestUser } from '../auth/decorators';
import { BillingAdminService } from '../billing/billing-admin.service';
import { seenFromPayload, subscriptionChange } from '../billing/subscription-change';
import { EventModerationService } from '../moderation/event-moderation.service';
import { type ContentRef, ModerationService } from '../moderation/moderation.service';
import { NotifierService } from '../notifications/notifier.service';

type Query = z.output<typeof approvalQuerySchema>;

const include = {
  requestedBy: { select: { id: true, name: true, role: true } },
  decidedBy: { select: { id: true, name: true } },
} satisfies Prisma.ApprovalRequestInclude;

type Row = Prisma.ApprovalRequestGetPayload<{ include: typeof include }>;

/**
 * The super admin's approval queue (A-15). Approving runs the requested
 * action (refund, extend or cancel a subscription, remove content, pause or
 * remove an event) as the super admin; rejecting just closes it. The requester is told either way.
 * An extend or cancel whose subscription changed since the request (ended,
 * set to end, or replaced by a newer one) is closed instead of run (audit B5).
 * Others see only their own requests.
 */
@Injectable()
export class ApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingAdminService,
    private readonly moderation: ModerationService,
    private readonly notifier: NotifierService,
    private readonly eventModeration: EventModerationService,
  ) {}

  async list(actor: RequestUser, q: Query): Promise<ApprovalList> {
    const dir = q.status === 'pending' ? 'asc' : 'desc';
    const rows = await this.prisma.approvalRequest.findMany({
      where: { status: q.status, ...(actor.role !== 'super_admin' && { requestedById: actor.id }) },
      orderBy: [{ createdAt: dir }, { id: dir }],
      ...(q.cursor && { cursor: { id: q.cursor }, skip: 1 }),
      take: q.limit + 1,
      include,
    });
    const page = rows.slice(0, q.limit);
    return {
      approvals: page.map(toApproval),
      nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  async approve(
    actor: RequestUser,
    id: string,
    note: string | null,
    ip: string | null,
  ): Promise<Approval> {
    const row = await this.claim(actor.id, id, 'approved', note);
    const payload = (row.payload ?? {}) as Record<string, unknown>;
    if (row.type === 'extend_subscription' || row.type === 'cancel_subscription') {
      const changed = await subscriptionChange(
        this.prisma,
        row.targetId,
        row.type,
        row.createdAt,
        seenFromPayload(payload),
      );
      if (changed) await this.closeAsChanged(actor, row, changed, ip);
    }
    try {
      switch (row.type) {
        case 'refund':
          await this.billing.doRefund(actor.id, row.targetId, num(payload.amount), row.reason, ip);
          break;
        case 'extend_subscription':
          await this.billing.doExtend(
            actor.id,
            row.targetId,
            num(payload.days) ?? 0,
            row.reason,
            ip,
          );
          break;
        case 'cancel_subscription':
          await this.billing.doCancel(
            actor.id,
            row.targetId,
            payload.atPeriodEnd === true,
            row.reason,
            ip,
          );
          break;
        case 'remove_content':
          // Support asked to pause or remove an event (A-11b).
          if (row.targetType === 'event') {
            await this.eventModeration.apply(
              actor.id,
              row.targetId,
              payload.action === 'pause' ? 'pause' : 'remove',
              str(payload.note) ?? row.reason,
              { blockPoster: payload.blockPoster === true, ip },
            );
            break;
          }
          await this.moderation.removeContent(
            actor.id,
            str(payload.shopId) ?? '',
            { type: payload.type as ContentRef['type'], id: row.targetId },
            str(payload.note) ?? row.reason,
            ip,
          );
          break;
      }
    } catch (error) {
      // The action failed: put the request back in the queue.
      await this.prisma.approvalRequest.update({
        where: { id },
        data: { status: 'pending', decidedById: null, decidedAt: null, decisionNote: null },
      });
      throw error;
    }
    await this.finish(actor, row, 'approved', note, ip);
    return this.get(id);
  }

  async reject(
    actor: RequestUser,
    id: string,
    note: string | null,
    ip: string | null,
  ): Promise<Approval> {
    const row = await this.claim(actor.id, id, 'rejected', note);
    await this.finish(actor, row, 'rejected', note, ip);
    return this.get(id);
  }

  /**
   * The subscription changed since the request: the request is closed as
   * rejected with the reason, the requester is told, and the super admin gets
   * SUBSCRIPTION_CHANGED. Nothing about the subscription changes.
   */
  private async closeAsChanged(
    actor: RequestUser,
    row: Row,
    reason: string,
    ip: string | null,
  ): Promise<never> {
    const decisionNote = `Subscription changed: ${reason}`;
    await this.prisma.approvalRequest.update({
      where: { id: row.id },
      data: { status: 'rejected', decisionNote },
    });
    await this.finish(actor, row, 'rejected', decisionNote, ip);
    throw new AppError(
      ErrorCode.SUBSCRIPTION_CHANGED,
      `${reason} The request was closed; ask again if it is still needed.`,
      HttpStatus.CONFLICT,
      { reason },
    );
  }

  /** Pending → decided, once: a second click (or a parallel one) gets APPROVAL_DECIDED. */
  private async claim(
    actorId: string,
    id: string,
    status: 'approved' | 'rejected',
    note: string | null,
  ): Promise<Row> {
    const { count } = await this.prisma.approvalRequest.updateMany({
      where: { id, status: 'pending' },
      data: { status, decidedById: actorId, decidedAt: new Date(), decisionNote: note },
    });
    const row = await this.prisma.approvalRequest.findUnique({ where: { id }, include });
    if (!row) throw new AppError(ErrorCode.NOT_FOUND, 'Request not found.', HttpStatus.NOT_FOUND);
    if (count === 0) {
      throw new AppError(
        ErrorCode.APPROVAL_DECIDED,
        'This request was already decided.',
        HttpStatus.CONFLICT,
        {
          status: row.status,
        },
      );
    }
    return row;
  }

  private async finish(
    actor: RequestUser,
    row: Row,
    status: 'approved' | 'rejected',
    note: string | null,
    ip: string | null,
  ): Promise<void> {
    await logActivity(this.prisma, {
      actorId: actor.id,
      action: `approval.${status === 'approved' ? 'approve' : 'reject'}`,
      targetType: 'approval',
      targetId: row.id,
      after: { type: row.type, targetType: row.targetType, targetId: row.targetId, note },
      ip,
    });
    await this.notifier.notify([
      {
        userId: row.requestedById,
        type: 'system',
        title: `Request ${status}`,
        body: `${row.type.replace(/_/g, ' ')}: ${row.reason}${note ? ` (${note})` : ''}`,
        link: `/approvals/${row.id}`,
      },
    ]);
  }

  private async get(id: string): Promise<Approval> {
    return toApproval(
      await this.prisma.approvalRequest.findUniqueOrThrow({ where: { id }, include }),
    );
  }
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function toApproval(r: Row): Approval {
  return {
    id: r.id,
    type: r.type,
    status: r.status,
    targetType: r.targetType,
    targetId: r.targetId,
    payload: r.payload,
    reason: r.reason,
    requestedBy: r.requestedBy,
    decidedBy: r.decidedBy,
    decisionNote: r.decisionNote,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}
