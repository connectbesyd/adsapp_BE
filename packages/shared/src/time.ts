import { type ShopTimings, WEEKDAYS, type Weekday } from './shops.js';

/** India Standard Time: UTC+05:30, no daylight saving. Shop hours are local times. */
const IST_OFFSET_MINUTES = 330;

/** Weekday and minutes since midnight in India for an instant. */
export function indiaClock(at: Date): { day: Weekday; minutes: number } {
  const local = new Date(at.getTime() + IST_OFFSET_MINUTES * 60_000);
  // getUTCDay: 0 = Sunday; WEEKDAYS starts on Monday.
  const day = WEEKDAYS[(local.getUTCDay() + 6) % 7]!;
  return { day, minutes: local.getUTCHours() * 60 + local.getUTCMinutes() };
}

/** The India calendar date of an instant, "YYYY-MM-DD". */
export function indiaDate(at: Date = new Date()): string {
  return new Date(at.getTime() + IST_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

/** The instant an India calendar day starts (00:00 IST), for "YYYY-MM-DD". */
export function indiaDayStart(date: string): Date {
  return new Date(Date.parse(`${date}T00:00:00Z`) - IST_OFFSET_MINUTES * 60_000);
}

/** The instant the India calendar month of `at` starts (the 1st, 00:00 IST). */
export function indiaMonthStart(at: Date = new Date()): Date {
  return indiaDayStart(`${indiaDate(at).slice(0, 7)}-01`);
}

/** "YYYY-MM-DD" plus n days (n may be negative). */
export function addDaysToDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h! * 60 + m!;
}

/**
 * Whether a shop is open at `at` (U-07 "open now", U-08). Closed on its weekly
 * holiday(s) and outside every opening period of that day; no timings = closed.
 */
export function isOpenAt(timings: ShopTimings | null, at: Date = new Date()): boolean {
  if (!timings) return false;
  const { day, minutes } = indiaClock(at);
  if (timings.holidays.includes(day)) return false;
  return timings[day].some((r) => minutes >= toMinutes(r.open) && minutes < toMinutes(r.close));
}
