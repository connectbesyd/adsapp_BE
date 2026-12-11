import {
  APPOINTMENT_TRANSITIONS,
  type CustomerAppointment,
  indiaDate,
  type ShopAppointment,
  tokenLabel,
  tokenWindow,
  UPCOMING_APPOINTMENT_STATUSES,
} from '@adsapp/shared';
import type { Appointment, AppointmentSession, Prisma } from '../../generated/prisma/client';
import type { NotifyInput } from '../notifications/notifier.service';

const IST = 330 * 60_000;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "9:45", "AM" in India time. */
function clock(at: Date): { time: string; half: 'AM' | 'PM' } {
  const local = new Date(at.getTime() + IST);
  const h = local.getUTCHours();
  const m = String(local.getUTCMinutes()).padStart(2, '0');
  return { time: `${h % 12 === 0 ? 12 : h % 12}:${m}`, half: h < 12 ? 'AM' : 'PM' };
}

/** "9:45–10:30 AM", or "11:45 AM–12:15 PM". */
export function formatWindow(from: Date, to: Date): string {
  const a = clock(from);
  const b = clock(to);
  return a.half === b.half
    ? `${a.time}–${b.time} ${b.half}`
    : `${a.time} ${a.half}–${b.time} ${b.half}`;
}

/** "9:00 AM". */
export function formatTime(at: Date): string {
  const c = clock(at);
  return `${c.time} ${c.half}`;
}

/** "Wed 2 Dec" in India time. */
export function formatDay(at: Date): string {
  const local = new Date(at.getTime() + IST);
  return `${DAYS[local.getUTCDay()]} ${local.getUTCDate()} ${MONTHS[local.getUTCMonth()]}`;
}

/** "HH:MM" India time, as sessions are named in requests. */
export function hhmm(at: Date): string {
  const local = new Date(at.getTime() + IST);
  return `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`;
}

type SessionTimes = Pick<AppointmentSession, 'startsAt' | 'endsAt'>;

export function windowOf(a: Pick<Appointment, 'expectedAt' | 'isExtra'>, s: SessionTimes) {
  return tokenWindow(a.expectedAt, s, a.isExtra);
}

export interface QueueRef {
  id: string;
  name: string;
  subtitle: string | null;
}

const queueRef = { select: { id: true, name: true, subtitle: true } } as const;

export type CustomerAppointmentRow = Appointment & {
  session: SessionTimes & { queue: QueueRef };
  shop: { id: string; name: string; slug: string; whatsapp: string | null };
};

export const customerAppointmentInclude = {
  session: { select: { startsAt: true, endsAt: true, queue: queueRef } },
  shop: { select: { id: true, name: true, slug: true, whatsapp: true } },
} as const;

/** What a customer alert needs: times, the queue's name and the shop's name. */
export const messageInclude = {
  session: { select: { startsAt: true, endsAt: true, queue: queueRef } },
  shop: { select: { name: true } },
} as const;

export function toCustomerAppointment(
  a: CustomerAppointmentRow,
  now = new Date(),
): CustomerAppointment {
  const w = windowOf(a, a.session);
  return {
    id: a.id,
    token: tokenLabel({ number: a.tokenNumber, isExtra: a.isExtra }),
    tokenNumber: a.tokenNumber,
    isExtra: a.isExtra,
    shop: a.shop,
    queue: a.session.queue,
    date: indiaDate(a.session.startsAt),
    session: { start: hhmm(a.session.startsAt), end: hhmm(a.session.endsAt) },
    window: { from: w.from.toISOString(), to: w.to.toISOString() },
    status: a.status,
    cancelledBy: a.cancelledBy,
    reason: a.statusReason,
    name: a.customerName,
    phone: a.customerPhone,
    canCancel: UPCOMING_APPOINTMENT_STATUSES.includes(a.status) && a.expectedAt > now,
    createdAt: a.createdAt.toISOString(),
  };
}

export function toShopAppointment(
  a: Appointment,
  s: SessionTimes,
  now = new Date(),
): ShopAppointment {
  const w = windowOf(a, s);
  // Done and no-show only once the session has started.
  const next = APPOINTMENT_TRANSITIONS[a.status].filter(
    (to) => (to !== 'completed' && to !== 'no_show') || s.startsAt <= now,
  );
  return {
    id: a.id,
    token: tokenLabel({ number: a.tokenNumber, isExtra: a.isExtra }),
    tokenNumber: a.tokenNumber,
    isExtra: a.isExtra,
    expectedAt: a.expectedAt.toISOString(),
    window: { from: w.from.toISOString(), to: w.to.toISOString() },
    name: a.customerName,
    phone: a.customerPhone,
    source: a.source,
    status: a.status,
    cancelledBy: a.cancelledBy,
    reason: a.statusReason,
    nextStatuses: [...next],
    createdAt: a.createdAt.toISOString(),
  };
}

type MessageRow = Prisma.AppointmentGetPayload<{ include: typeof messageInclude }>;

/** "City Clinic · Dr. Meera": the queue's name only when it says more than the shop's. */
export function placeLabel(a: {
  shop: { name: string };
  session: { queue: { name: string } };
}): string {
  const queue = a.session.queue.name;
  return queue === 'Main' || queue === a.shop.name ? a.shop.name : `${a.shop.name} · ${queue}`;
}

/** The alert a customer gets when their token is confirmed, rejected, cancelled … */
export function customerMessage(a: MessageRow, what: string, reason: string | null): NotifyInput {
  const label = tokenLabel({ number: a.tokenNumber, isExtra: a.isExtra });
  const w = windowOf(a, a.session);
  const when = `${formatDay(a.session.startsAt)}, ${formatWindow(w.from, w.to)}`;
  return {
    userId: a.userId!,
    type: 'appointment_update',
    shopId: a.shopId,
    appointmentId: a.id,
    title: `Token ${label} ${what}`,
    body: reason ? `${placeLabel(a)}: ${reason}` : `${placeLabel(a)} · ${when}`,
    link: `/appointments/${a.id}`,
  };
}
