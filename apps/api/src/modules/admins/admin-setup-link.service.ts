import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { type Env } from '../../config/env.schema';
import { MailService } from '../../infra/mail/mail.module';
import { REDIS } from '../../infra/redis/redis.module';

/** How long an invite or password-reset link works. */
export const SETUP_LINK_TTL_SECONDS = 48 * 3600;

export type SetupLinkPurpose = 'invite' | 'reset';

export interface SetupLinkRecord {
  userId: string;
  purpose: SetupLinkPurpose;
}

/**
 * One-time links to set an admin password (A-02): sent when an admin is
 * invited, and as "reset password" later. Only a SHA-256 of the token is
 * stored in Valkey; each link works once, for 48 hours, and a newer link for
 * the same admin cancels the older one. The token travels in the URL fragment
 * (#token=…), so it never reaches server logs or Referer headers.
 */
@Injectable()
export class AdminSetupLinkService {
  private readonly logger = new Logger(AdminSetupLinkService.name);
  private readonly appUrl: string;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly mail: MailService,
    config: ConfigService<Env, true>,
  ) {
    this.appUrl = config.get('ADMIN_APP_URL', { infer: true }).replace(/\/+$/, '');
  }

  /** Issues a new link (older ones stop working) and emails it. False if the email failed. */
  async send(
    user: { id: string; email: string; name: string | null },
    purpose: SetupLinkPurpose,
  ): Promise<boolean> {
    const token = randomBytes(32).toString('base64url');
    const hash = sha256(token);
    const record: SetupLinkRecord = { userId: user.id, purpose };

    const previous = await this.redis.get(userKey(user.id));
    const tx = this.redis.multi();
    if (previous) tx.del(linkKey(previous));
    tx.set(linkKey(hash), JSON.stringify(record), 'EX', SETUP_LINK_TTL_SECONDS);
    tx.set(userKey(user.id), hash, 'EX', SETUP_LINK_TTL_SECONDS);
    await tx.exec();

    const url = `${this.appUrl}/setup-password#token=${token}`;
    const hello = user.name ? `Hi ${user.name},` : 'Hi,';
    const message =
      purpose === 'invite'
        ? {
            subject: "You're invited to the Adsapp admin panel",
            text: `${hello}\n\nYou've been given an Adsapp admin account. Set your password here (the link works once, for 48 hours):\n\n${url}\n\nThen log in with this email, your password and the code we email you.`,
          }
        : {
            subject: 'Reset your Adsapp admin password',
            text: `${hello}\n\nSet a new password for your Adsapp admin account here (the link works once, for 48 hours):\n\n${url}\n\nIf you didn't expect this, tell your manager.`,
          };
    try {
      await this.mail.send({ to: user.email, ...message });
      return true;
    } catch (error) {
      this.logger.warn(`Setup link email to admin ${user.id} failed: ${String(error)}`);
      return false;
    }
  }

  /** Uses up a link. Null when it expired, was used, or was replaced by a newer one. */
  async consume(token: string): Promise<SetupLinkRecord | null> {
    const hash = sha256(token);
    const raw = await this.redis.getdel(linkKey(hash));
    if (!raw) return null;
    const record = JSON.parse(raw) as SetupLinkRecord;
    await this.redis.del(userKey(record.userId));
    return record;
  }

  /** Cancels any open link for this admin (e.g. when the account is disabled). */
  async revoke(userId: string): Promise<void> {
    const previous = await this.redis.getdel(userKey(userId));
    if (previous) await this.redis.del(linkKey(previous));
  }
}

function sha256(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function linkKey(hash: string): string {
  return `admin:setup:${hash}`;
}

function userKey(userId: string): string {
  return `admin:setup-user:${userId}`;
}
