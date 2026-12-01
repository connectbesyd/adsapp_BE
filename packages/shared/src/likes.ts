import { z } from 'zod';

/**
 * Likes on offers and events (U-29). Logged-in customers only, one per person
 * per post; liking twice or unliking twice changes nothing. Owners and staff
 * can't like their own shop's offers, and posters can't like their own events.
 * Likes feed the "popular" order of the feeds (U-34).
 */

/** Answer of PUT and DELETE /offers/:id/like and /events/:id/like. */
export const likeStateSchema = z.object({
  liked: z.boolean(),
  likeCount: z.number().int(),
});
export type LikeState = z.infer<typeof likeStateSchema>;

/** Likes and unlikes per person per minute. */
export const LIKE_RATE_LIMIT = { limit: 60, windowSeconds: 60 } as const;
