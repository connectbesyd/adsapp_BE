/**
 * Default plan limits (Free / Basic / Premium).
 * The `Plan` table is the source of truth at runtime; these defaults seed it.
 * The rest is filled in when the plans module is built — see CLAUDE.md rule 4 and PRD §4.
 */

export type PlanCode = 'free' | 'basic' | 'premium';

/** Staff logins per plan besides the owner (S-18). Seeds `plans.max_staff`. */
export const DEFAULT_MAX_STAFF: Readonly<Record<PlanCode, number>> = {
  free: 0,
  basic: 1,
  premium: 1,
};
