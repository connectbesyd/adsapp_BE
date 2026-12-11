import {
  appointmentScheduleSchema,
  appointmentsAccess,
  bookingWindowEnd,
  canMoveAppointment,
  closeAppointmentSessionSchema,
  EMPTY_APPOINTMENT_SCHEDULE,
  indiaDateTime,
  planDaySessions,
  queueBookable,
  reopenAppointmentSessionSchema,
  sessionTokenCount,
  tokenLabel,
  tokenTime,
  tokenWindow,
} from '@adsapp/shared';
import { formatWindow } from './appointment.mapper';
import { plannedDay } from './appointment-days';
import { publicSession } from './appointment-availability';

/** The clinic from the plan: 6 minutes per person, 9–11 AM and 2–5 PM. */
const clinic = [
  { start: '09:00', end: '11:00', minutes: 6 },
  { start: '14:00', end: '17:00', minutes: 6 },
];
const DATE = '2026-12-02'; // a Wednesday
const schedule = { ...EMPTY_APPOINTMENT_SCHEDULE, wed: clinic };

const [morning, afternoon] = plannedDay(schedule, DATE).map((s) => ({ ...s, id: 'x' }));

const shown = (n: number, isExtra = false, s = morning!) => {
  const at = tokenTime(s, { number: n, isExtra });
  const w = tokenWindow(at, s, isExtra);
  return formatWindow(w.from, w.to);
};

describe('appointment tokens (S-21, U-35)', () => {
  it('numbers run on through the day: 9–11 is #1–#20, 2–5 is #21–#50', () => {
    expect(planDaySessions(clinic)).toEqual([
      { start: '09:00', end: '11:00', minutes: 6, firstToken: 1, tokenCount: 20 },
      { start: '14:00', end: '17:00', minutes: 6, firstToken: 21, tokenCount: 30 },
    ]);
  });

  it('counts whole people only (9–11 at 7 minutes = 17 tokens)', () => {
    expect(sessionTokenCount({ start: '09:00', end: '11:00', minutes: 7 })).toBe(17);
  });

  it('a weekday without sessions has no day plan', () => {
    expect(plannedDay(schedule, '2026-12-03')).toEqual([]);
  });

  it('customers see a quarter-hour window, never the exact time', () => {
    expect(tokenTime(morning!, { number: 13, isExtra: false })).toEqual(
      indiaDateTime(DATE, '10:12'),
    );
    expect(shown(13)).toBe('9:45–10:30 AM');
    expect(shown(1)).toBe('9:00–9:15 AM'); // never before the session starts
    expect(shown(20)).toBe('10:30–11:00 AM'); // never after it ends
    expect(shown(21, false, afternoon)).toBe('2:00–2:15 PM');
    expect(shown(50, false, afternoon)).toBe('4:30–5:00 PM');
  });

  it('extra tokens come after the session, E1 at its end', () => {
    expect(tokenTime(morning!, { number: 1, isExtra: true })).toEqual(indiaDateTime(DATE, '11:00'));
    expect(shown(1, true)).toBe('10:45–11:15 AM');
    expect(shown(2, true)).toBe('10:45–11:30 AM');
    expect(tokenLabel({ number: 2, isExtra: true })).toBe('E2');
    expect(tokenLabel({ number: 13, isExtra: false })).toBe('#13');
  });

  it('a window across noon names both halves', () => {
    expect(formatWindow(indiaDateTime(DATE, '11:45'), indiaDateTime(DATE, '12:15'))).toBe(
      '11:45 AM–12:15 PM',
    );
  });

  it('rejects overlapping sessions and a session shorter than one person', () => {
    const bad = appointmentScheduleSchema.safeParse({
      wed: [
        { start: '09:00', end: '11:00', minutes: 6 },
        { start: '10:30', end: '12:00', minutes: 6 },
      ],
    });
    expect(bad.success).toBe(false);
    expect(
      appointmentScheduleSchema.safeParse({ mon: [{ start: '09:00', end: '09:05', minutes: 6 }] })
        .success,
    ).toBe(false);
  });

  it('"open till": the next N days, or the end of this month', () => {
    const now = new Date('2026-11-30T06:00:00Z'); // 30 Nov, India
    expect(bookingWindowEnd('days', 7, now)).toBe('2026-12-06');
    expect(bookingWindowEnd('days', 1, now)).toBe('2026-11-30');
    expect(bookingWindowEnd('month_end', 7, now)).toBe('2026-11-30');
    expect(bookingWindowEnd('month_end', 7, new Date('2026-12-02T06:00:00Z'))).toBe('2026-12-31');
  });

  it('bookings need the package, a live shop, bookings on and a queue with a session', () => {
    const later = new Date(Date.now() + 86_400_000);
    const live = { status: 'live', appointmentsUntil: later };
    const on = { enabled: true };
    const queues = [{ schedule }];
    expect(appointmentsAccess({ status: 'live', appointmentsUntil: null }, on, queues)).toEqual({
      open: false,
      reason: 'package',
    });
    expect(
      appointmentsAccess({ status: 'paused', appointmentsUntil: later }, on, queues).reason,
    ).toBe('shop_not_live');
    expect(appointmentsAccess(live, { enabled: false }, queues).reason).toBe('off');
    expect(appointmentsAccess(live, null, queues).reason).toBe('off');
    expect(
      appointmentsAccess(live, on, [{ schedule: EMPTY_APPOINTMENT_SCHEDULE }]).reason,
    ).toBe('no_sessions');
    expect(appointmentsAccess(live, on, []).reason).toBe('no_sessions');
    expect(appointmentsAccess(live, on, queues).open).toBe(true);
    // One doctor without sessions doesn't close the clinic while another has some.
    expect(
      appointmentsAccess(live, on, [{ schedule: EMPTY_APPOINTMENT_SCHEDULE }, { schedule }]).open,
    ).toBe(true);
  });

  it('a queue is bookable only when on, within the package limit and not deleted', () => {
    const q = { active: true, disabledAt: null, archivedAt: null };
    expect(queueBookable(q)).toBe(true);
    expect(queueBookable({ ...q, active: false })).toBe(false);
    expect(queueBookable({ ...q, disabledAt: new Date() })).toBe(false);
    expect(queueBookable({ ...q, archivedAt: new Date() })).toBe(false);
  });

  it('close and reopen: a range of at most 31 days, not with one session', () => {
    const ok = closeAppointmentSessionSchema.safeParse({
      queueId: '0193b3a0-0000-7000-8000-000000000001',
      date: '2026-12-02',
      toDate: '2026-12-10',
      reason: 'Doctor on leave',
    });
    expect(ok.success).toBe(true);
    const bad = (over: Record<string, unknown>) =>
      closeAppointmentSessionSchema.safeParse({ date: '2026-12-02', reason: 'Holiday', ...over })
        .success;
    expect(bad({ toDate: '2026-12-01' })).toBe(false);
    expect(bad({ toDate: '2027-01-02' })).toBe(false); // 32 days
    expect(bad({ toDate: '2027-01-01' })).toBe(true); // 31 days
    expect(bad({ toDate: '2026-12-03', sessionStart: '09:00' })).toBe(false);
    expect(reopenAppointmentSessionSchema.safeParse({ date: '2026-12-02' }).success).toBe(true);
  });

  it('status moves only forward', () => {
    expect(canMoveAppointment('pending', 'confirmed')).toBe(true);
    expect(canMoveAppointment('pending', 'rejected')).toBe(true);
    expect(canMoveAppointment('confirmed', 'completed')).toBe(true);
    expect(canMoveAppointment('confirmed', 'rejected')).toBe(false);
    expect(canMoveAppointment('completed', 'no_show')).toBe(false);
    expect(canMoveAppointment('cancelled', 'confirmed')).toBe(false);
  });

  it('a session shows tokens left, full, over or closed', () => {
    const before = indiaDateTime(DATE, '08:00');
    const held = (nums: number[]) => nums.map((n) => ({ sessionId: 'x', tokenNumber: n }));
    expect(publicSession(morning!, held([1, 2]), before)).toMatchObject({
      state: 'open',
      tokensLeft: 18,
      firstToken: 1,
      lastToken: 20,
    });
    const all = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(publicSession(morning!, held(all), before).state).toBe('full');
    // At 10:57 only #20 (10:54) is left and its time has passed.
    expect(
      publicSession(morning!, held(all.slice(0, 19)), indiaDateTime(DATE, '10:57')).state,
    ).toBe('over');
    expect(publicSession({ ...morning!, closedAt: before }, [], before).state).toBe('closed');
  });
});
