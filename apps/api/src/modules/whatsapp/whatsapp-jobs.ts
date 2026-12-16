/** Jobs on the `whatsapp` queue (S-25). */
export const WhatsappJob = {
  /** Send one queued message; retried with backoff, then failed and refunded. */
  SEND: 'whatsapp.send',
} as const;

export interface WhatsappSendJobData {
  messageId: string;
}

/** Tries before a message is given up (failed, credit back). */
export const SEND_ATTEMPTS = 5;
