import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type AdminTicket,
  type AdminTicketPage,
  type adminTicketQuerySchema,
  type adminTicketReplySchema,
  type adminTicketUpdateSchema,
  type createTicketSchema,
  ErrorCode,
  isAdminRole,
  type Ticket,
  type TicketList,
  type TicketMessage,
  ticketRef,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import type { RequestUser } from '../auth/decorators';
import { NotifierService } from '../notifications/notifier.service';

type Create = z.output<typeof createTicketSchema>;
type AdminQuery = z.output<typeof adminTicketQuerySchema>;
type AdminReply = z.output<typeof adminTicketReplySchema>;
type AdminUpdate = z.output<typeof adminTicketUpdateSchema>;

const detailInclude = {
  shop: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true, role: true } },
  assignedTo: { select: { id: true, name: true } },
  messages: {
    orderBy: { createdAt: 'asc' },
    include: { author: { select: { name: true, role: true } } },
  },
} satisfies Prisma.SupportTicketInclude;

type DetailRow = Prisma.SupportTicketGetPayload<{ include: typeof detailInclude }>;

const summaryInclude = {
  shop: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true, role: true } },
  assignedTo: { select: { id: true, name: true } },
} satisfies Prisma.SupportTicketInclude;

type SummaryRow = Prisma.SupportTicketGetPayload<{ include: typeof summaryInclude }>;

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'Ticket not found.', HttpStatus.NOT_FOUND);

/**
 * Support tickets. Customers and shop owners raise them and read the
 * replies (S-16; an owner's ticket is linked to their shop). Admins see all
 * of them, assign them, change the status, reply, and leave internal notes
 * the customer never sees (A-14). A reply tells the customer in the bell; a
 * customer's message re-opens a resolved ticket.
 */
@Injectable()
export class TicketsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifierService,
    private readonly rateLimit: RateLimitService,
  ) {}

  // ─── Customer and owner (S-16) ──────────────────────────────────

  async create(user: RequestUser, input: Create): Promise<Ticket> {
    await this.rateLimit.consume(`tickets:${user.id}`, 10, 86_400, 'Too many tickets today.');
    const shop =
      user.role === 'owner'
        ? await this.prisma.shop.findUnique({ where: { ownerId: user.id }, select: { id: true } })
        : null;
    const ticket = await this.prisma.supportTicket.create({
      data: {
        createdById: user.id,
        shopId: shop?.id ?? null,
        subject: input.subject,
        messages: { create: { authorId: user.id, body: input.body } },
      },
      include: detailInclude,
    });
    return toTicket(ticket, false);
  }

  async mine(userId: string): Promise<TicketList> {
    const rows = await this.prisma.supportTicket.findMany({
      where: { createdById: userId },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      include: summaryInclude,
    });
    return { tickets: rows.map(toSummary) };
  }

  async getMine(userId: string, id: string): Promise<Ticket> {
    const row = await this.prisma.supportTicket.findFirst({
      where: { id, createdById: userId },
      include: detailInclude,
    });
    if (!row) throw notFound();
    return toTicket(row, false);
  }

  async replyMine(userId: string, id: string, body: string): Promise<Ticket> {
    await this.rateLimit.consume(`ticket-msg:${userId}`, 60, 3600);
    const ticket = await this.prisma.supportTicket.findFirst({
      where: { id, createdById: userId },
      select: { id: true },
    });
    if (!ticket) throw notFound();
    await this.prisma.$transaction([
      this.prisma.ticketMessage.create({ data: { ticketId: id, authorId: userId, body } }),
      this.prisma.supportTicket.update({
        where: { id },
        data: { status: 'open', resolvedAt: null },
      }),
    ]);
    return this.getMine(userId, id);
  }

  // ─── Admin (A-14) ───────────────────────────────────────────────

  async list(actor: RequestUser, q: AdminQuery): Promise<AdminTicketPage> {
    const assigned =
      q.assigned === 'me'
        ? { assignedToId: actor.id }
        : q.assigned === 'unassigned'
          ? { assignedToId: null }
          : q.assigned
            ? { assignedToId: q.assigned }
            : {};
    const rows = await this.prisma.supportTicket.findMany({
      where: {
        ...(q.status && { status: q.status }),
        ...assigned,
        ...(q.cursor && { id: { lt: q.cursor } }),
      },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      include: summaryInclude,
    });
    const page = rows.slice(0, q.limit);
    return {
      tickets: page.map(toAdminSummary),
      nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  async get(id: string): Promise<AdminTicket> {
    const row = await this.prisma.supportTicket.findUnique({
      where: { id },
      include: detailInclude,
    });
    if (!row) throw notFound();
    return { ...toAdminSummary(row), messages: row.messages.map((m) => toMessage(m, true)) };
  }

  async reply(actor: RequestUser, id: string, input: AdminReply): Promise<AdminTicket> {
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id },
      select: { number: true, status: true, assignedToId: true, createdById: true, subject: true },
    });
    if (!ticket) throw notFound();
    await this.prisma.$transaction([
      this.prisma.ticketMessage.create({
        data: { ticketId: id, authorId: actor.id, body: input.body, isInternal: input.internal },
      }),
      this.prisma.supportTicket.update({
        where: { id },
        data: {
          // A public reply picks the ticket up if nobody has it.
          ...(!input.internal && ticket.status === 'open' && { status: 'in_progress' }),
          ...(!input.internal && !ticket.assignedToId && { assignedToId: actor.id }),
        },
      }),
    ]);
    if (!input.internal) {
      await this.notifier.notify([
        {
          userId: ticket.createdById,
          type: 'ticket_reply',
          title: `Reply to ticket ${ticketRef(ticket.number)}`,
          body: input.body.length > 120 ? `${input.body.slice(0, 117)}…` : input.body,
          link: `/help/tickets/${id}`,
        },
      ]);
    }
    return this.get(id);
  }

  async update(
    actor: RequestUser,
    id: string,
    input: AdminUpdate,
    ip: string | null,
  ): Promise<AdminTicket> {
    if (input.assignedToId) {
      const assignee = await this.prisma.user.findUnique({
        where: { id: input.assignedToId },
        select: { role: true, status: true },
      });
      if (!assignee || !isAdminRole(assignee.role) || assignee.status !== 'active') {
        throw new AppError(
          ErrorCode.VALIDATION_FAILED,
          'Assign to an active admin account.',
          HttpStatus.BAD_REQUEST,
          {
            issues: [{ path: 'assignedToId', message: 'Not an admin' }],
          },
        );
      }
    }
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.supportTicket.findUnique({
        where: { id },
        select: { status: true, assignedToId: true },
      });
      if (!before) throw notFound();
      await tx.supportTicket.update({
        where: { id },
        data: {
          ...(input.status && {
            status: input.status,
            resolvedAt: input.status === 'resolved' ? new Date() : null,
          }),
          ...(input.assignedToId !== undefined && { assignedToId: input.assignedToId }),
        },
      });
      await logActivity(tx, {
        actorId: actor.id,
        action: 'ticket.update',
        targetType: 'ticket',
        targetId: id,
        before,
        after: { ...before, ...input },
        ip,
      });
    });
    return this.get(id);
  }
}

function toMessage(m: DetailRow['messages'][number], forAdmin: boolean): TicketMessage {
  const fromAdsapp = isAdminRole(m.author.role);
  return {
    id: m.id,
    body: m.body,
    from: fromAdsapp ? 'adsapp' : 'customer',
    // Customers see "Adsapp support", not the admin's name.
    authorName: fromAdsapp && !forAdmin ? 'Adsapp support' : m.author.name,
    internal: m.isInternal,
    createdAt: m.createdAt.toISOString(),
  };
}

function toSummary(t: SummaryRow) {
  return {
    id: t.id,
    number: Number(t.number),
    subject: t.subject,
    status: t.status,
    shop: t.shop,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

function toAdminSummary(t: SummaryRow) {
  return { ...toSummary(t), createdBy: t.createdBy, assignedTo: t.assignedTo };
}

function toTicket(t: DetailRow, forAdmin: boolean): Ticket {
  return {
    ...toSummary(t),
    // Internal notes never leave the admin panel.
    messages: t.messages
      .filter((m) => forAdmin || !m.isInternal)
      .map((m) => toMessage(m, forAdmin)),
  };
}
