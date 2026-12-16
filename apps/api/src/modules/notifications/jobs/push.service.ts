import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JWT } from 'google-auth-library';
import { type Env } from '../../../config/env.schema';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import type { PushJobData } from '../notification-jobs';

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

/**
 * Browser push through Firebase Cloud Messaging (HTTP v1 API), signed with
 * the service account in FCM_*. Tokens FCM reports as gone are deleted
 * (PRD §13.3). Without FCM settings push is skipped; the in-app bell still
 * works. Best effort: failures are logged, never retried.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly client: JWT | null;
  private readonly projectId: string | undefined;
  private readonly webBase: string;
  /** Parallel requests to FCM per job (`PUSH_PARALLEL`, LIM-17). */
  private readonly parallel: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.projectId = config.get('FCM_PROJECT_ID', { infer: true });
    const email = config.get('FCM_CLIENT_EMAIL', { infer: true });
    const key = config.get('FCM_PRIVATE_KEY', { infer: true });
    this.client =
      this.projectId && email && key
        ? new JWT({ email, key: key.replace(/\\n/g, '\n'), scopes: [FCM_SCOPE] })
        : null;
    this.webBase = config.get('WEB_APP_URL', { infer: true }).replace(/\/+$/, '');
    this.parallel = config.get('PUSH_PARALLEL', { infer: true }) ?? 20;
  }

  get enabled(): boolean {
    return this.client !== null;
  }

  /** Sends to every device of these users. Returns how many pushes FCM accepted. */
  async send(job: PushJobData): Promise<{ sent: number; removed: number }> {
    if (!this.client) {
      this.logger.debug(`FCM not configured; push "${job.title}" skipped`);
      return { sent: 0, removed: 0 };
    }
    const tokens = await this.prisma.pushSubscription.findMany({
      where: { userId: { in: job.userIds }, user: { status: 'active' } },
      select: { fcmToken: true },
    });
    if (tokens.length === 0) return { sent: 0, removed: 0 };

    const { token: accessToken } = await this.client.getAccessToken();
    if (!accessToken) throw new Error('FCM access token missing');

    const dead: string[] = [];
    let sent = 0;
    for (let i = 0; i < tokens.length; i += this.parallel) {
      const results = await Promise.all(
        tokens.slice(i, i + this.parallel).map((t) => this.sendOne(accessToken, t.fcmToken, job)),
      );
      results.forEach((result, j) => {
        if (result === 'ok') sent++;
        if (result === 'gone') dead.push(tokens[i + j]!.fcmToken);
      });
    }
    if (dead.length > 0) {
      await this.prisma.pushSubscription.deleteMany({ where: { fcmToken: { in: dead } } });
    }
    return { sent, removed: dead.length };
  }

  private async sendOne(
    accessToken: string,
    token: string,
    job: PushJobData,
  ): Promise<'ok' | 'gone' | 'failed'> {
    const link = job.link ? `${this.webBase}${job.link}` : this.webBase;
    const message = {
      token,
      notification: { title: job.title, body: job.body },
      data: { type: job.type, link: job.link ?? '/' },
      // Web push opens this page on tap; FCM accepts only https links.
      ...(link.startsWith('https://') && { webpush: { fcm_options: { link } } }),
    };
    try {
      const res = await fetch(
        `https://fcm.googleapis.com/v1/projects/${this.projectId}/messages:send`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ message }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (res.ok) return 'ok';
      const text = await res.text();
      // 404 UNREGISTERED: the browser dropped the token; 400 on a token = malformed.
      if (res.status === 404 || (res.status === 400 && text.includes('registration token'))) {
        return 'gone';
      }
      this.logger.warn(`FCM ${res.status}: ${text.slice(0, 200)}`);
      return 'failed';
    } catch (error) {
      this.logger.warn(`FCM request failed: ${String(error)}`);
      return 'failed';
    }
  }
}
