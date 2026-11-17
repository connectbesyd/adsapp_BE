/**
 * Enums shared by the API and the frontends.
 * Domain enums (shop status, order status, …) are added with their modules.
 */

/** Queue names used by the API (producer) and the worker (consumer). */
export const QueueName = {
  DEFAULT: 'default',
} as const;

export type QueueName = (typeof QueueName)[keyof typeof QueueName];
