import { z } from 'zod';

/**
 * Support tickets: raised by customers and shop owners (S-16), handled in the
 * admin panel (A-14). Internal notes are visible to admins only.
 */

export const TicketStatus = {
  OPEN: 'open',
  IN_PROGRESS: 'in_progress',
  RESOLVED: 'resolved',
} as const;
export type TicketStatus = (typeof TicketStatus)[keyof typeof TicketStatus];

const body = z.string().trim().min(1).max(2000);

export const createTicketSchema = z.object({
  subject: z.string().trim().min(3).max(120),
  body,
});
export type CreateTicketInput = z.input<typeof createTicketSchema>;

export const ticketMessageInputSchema = z.object({ body });
export type TicketMessageInput = z.input<typeof ticketMessageInputSchema>;

export const ticketMessageSchema = z.object({
  id: z.string(),
  body: z.string(),
  /** customer = the user or shop that raised it; adsapp = the support team. */
  from: z.enum(['customer', 'adsapp']),
  authorName: z.string().nullable(),
  /** Admin-only note (never sent to the customer). */
  internal: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type TicketMessage = z.infer<typeof ticketMessageSchema>;

/**
 * A ticket's id as people see it (decided 18 Dec 2026): `TKT-000012` from its
 * running `number`, padded to 6 digits (longer once past 999,999). Use it on
 * every screen and message, never the bare number.
 */
export function ticketRef(number: number | bigint): string {
  return `TKT-${String(number).padStart(6, '0')}`;
}

export const ticketSummarySchema = z.object({
  id: z.string(),
  /** Running number; show it as `ticketRef(number)` ("TKT-001024"). */
  number: z.number().int(),
  subject: z.string(),
  status: z.enum(TicketStatus),
  shop: z.object({ id: z.string(), name: z.string() }).nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type TicketSummary = z.infer<typeof ticketSummarySchema>;

export const ticketSchema = ticketSummarySchema.extend({ messages: z.array(ticketMessageSchema) });
export type Ticket = z.infer<typeof ticketSchema>;

export const ticketListSchema = z.object({ tickets: z.array(ticketSummarySchema) });
export type TicketList = z.infer<typeof ticketListSchema>;

// ─── Admin (A-14) ───────────────────────────────────────────────────

export const adminTicketQuerySchema = z.object({
  status: z.enum(TicketStatus).optional(),
  /** me = assigned to the caller; unassigned; or an admin's id. */
  assigned: z.union([z.enum(['me', 'unassigned']), z.uuid()]).optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type AdminTicketQuery = z.input<typeof adminTicketQuerySchema>;

export const adminTicketSummarySchema = ticketSummarySchema.extend({
  createdBy: z.object({ id: z.string(), name: z.string().nullable(), role: z.string() }),
  assignedTo: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
});
export type AdminTicketSummary = z.infer<typeof adminTicketSummarySchema>;

export const adminTicketSchema = adminTicketSummarySchema.extend({
  messages: z.array(ticketMessageSchema),
});
export type AdminTicket = z.infer<typeof adminTicketSchema>;

export const adminTicketPageSchema = z.object({
  tickets: z.array(adminTicketSummarySchema),
  nextCursor: z.string().nullable(),
});
export type AdminTicketPage = z.infer<typeof adminTicketPageSchema>;

export const adminTicketReplySchema = z.object({
  body,
  /** Note for the team only. */
  internal: z.boolean().default(false),
});
export type AdminTicketReplyInput = z.input<typeof adminTicketReplySchema>;

export const adminTicketUpdateSchema = z
  .object({
    status: z.enum(TicketStatus),
    /** An admin's id, or null to unassign. */
    assignedToId: z.uuid().nullable(),
  })
  .partial()
  .refine((u) => Object.keys(u).length > 0, { message: 'Nothing to change' });
export type AdminTicketUpdateInput = z.input<typeof adminTicketUpdateSchema>;
