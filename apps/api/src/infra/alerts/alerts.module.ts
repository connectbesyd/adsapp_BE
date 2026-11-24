import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Env } from '../../config/env.schema';

/**
 * Tells the team about things that need a human, in a Discord channel
 * (DISCORD_ALERT_WEBHOOK_URL). Never throws and never blocks the caller for
 * long: a broken webhook must not break a login. Without the URL it only logs.
 * The URL is a secret: it is never logged.
 */
@Injectable()
export class AlertService {
  private readonly logger = new Logger(AlertService.name);
  private readonly webhookUrl: string | undefined;
  private readonly environment: string;

  constructor(config: ConfigService<Env, true>) {
    this.webhookUrl = config.get('DISCORD_ALERT_WEBHOOK_URL', { infer: true });
    this.environment = config.get('NODE_ENV', { infer: true });
  }

  async send(message: string): Promise<void> {
    this.logger.warn(`ALERT: ${message}`);
    if (!this.webhookUrl) return;
    try {
      const response = await fetch(this.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Discord messages are limited to 2000 characters.
        body: JSON.stringify({
          content: `[adsapp ${this.environment}] ${message}`.slice(0, 1900),
          allowed_mentions: { parse: [] },
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) this.logger.error(`Discord alert failed: HTTP ${response.status}`);
    } catch (error) {
      this.logger.error(
        `Discord alert failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}

@Global()
@Module({ providers: [AlertService], exports: [AlertService] })
export class AlertsModule {}
