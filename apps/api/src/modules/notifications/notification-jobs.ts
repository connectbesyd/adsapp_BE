/** Jobs on the `notifications` queue (QueueName.NOTIFICATIONS). */
export const NotificationJob = {
  /** Tell a shop's followers about a new offer or coupon (S-10), in batches of 500. */
  NOTIFY_FOLLOWERS: 'notify.followers',
  /** Browser push (FCM) to every device of these users. */
  PUSH: 'push.send',
} as const;

export interface NotifyFollowersJobData {
  offerId: string;
  /** offer = the offer was published; coupon = a coupon was switched on later. */
  kind: 'offer' | 'coupon';
  /** Set after the first step: the message, and the last follower done (resume point). */
  message?: FanoutMessage;
  cursor?: string;
  sent?: number;
}

export interface FanoutMessage {
  shopId: string;
  type: 'new_offer' | 'new_coupon';
  title: string;
  body: string;
  link: string;
}

export interface PushJobData {
  userIds: string[];
  title: string;
  body: string;
  /** Path in the web app, e.g. /orders/<id>. */
  link: string | null;
  type: string;
}

/** Followers per batch (PRD §12 rule 4) and users per push job. */
export const FANOUT_BATCH = 500;
