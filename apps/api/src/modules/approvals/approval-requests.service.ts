import { Injectable } from '@nestjs/common';
import type { AdminActionResult, ApprovalType } from '@adsapp/shared';
import { logActivity } from '../../common/activity-log/activity-log';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import type { RequestUser } from '../auth/decorators';
import { NotifierService } from '../notifications/notifier.service';

export interface ApprovalInput {
  type: ApprovalType;
  targetType: string;
  targetId: string;
  /** What the super admin approves, e.g. { amount: 49900 }. */
  payload: Prisma.InputJsonObject;
  reason: string;
}

/**
 * "Request only" actions (PRD §3 matrix, A-15): refunds and subscription
 * changes asked by an admin or manager, and content removal asked by
 * support, wait in the super admin's queue. Logged, and the super admin is
 * told in the bell.
 */
@Injectable()
export class ApprovalRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifierService,
  ) {}

  /** Only the super admin acts at once; everyone else requests. */
  static decidesAlone(actor: RequestUser): boolean {
    return actor.role === 'super_admin';
  }

  async request(
    actor: RequestUser,
    input: ApprovalInput,
    ip: string | null,
  ): Promise<AdminActionResult> {
    const id = await this.prisma.$transaction(async (tx) => {
      const row = await tx.approvalRequest.create({
        data: {
          type: input.type,
          requestedById: actor.id,
          targetType: input.targetType,
          targetId: input.targetId,
          payload: input.payload,
          reason: input.reason,
        },
        select: { id: true },
      });
      await logActivity(tx, {
        actorId: actor.id,
        action: 'approval.request',
        targetType: input.targetType,
        targetId: input.targetId,
        after: { approvalId: row.id, type: input.type, ...input.payload, reason: input.reason },
        ip,
      });
      return row.id;
    });
    const superAdmins = await this.prisma.user.findMany({
      where: { role: 'super_admin', status: 'active' },
      select: { id: true },
    });
    await this.notifier.notify(
      superAdmins.map((u) => ({
        userId: u.id,
        type: 'system' as const,
        title: 'Approval needed',
        body: `${input.type.replace(/_/g, ' ')}: ${input.reason}`,
        link: `/approvals/${id}`,
      })),
    );
    return { status: 'requested', approvalId: id };
  }
}
