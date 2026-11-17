import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode } from '@adsapp/shared';
import { AppError } from '../../../common/errors/app-error';
import { type Env } from '../../../config/env.schema';
import { MailService } from '../../../infra/mail/mail.module';
import { OTP } from '../auth.constants';
import type { OtpTarget } from './otp.service';

const MINUTES = OTP.TTL_SECONDS / 60;

/**
 * Delivers OTPs. Email goes through SMTP. SMS goes through MSG91 once DLT is
 * approved; until then (`SMS_ENABLED=false`) SMS codes are written to the log
 * outside production, and refused in production (use email OTP).
 */
@Injectable()
export class OtpSender {
  private readonly logger = new Logger(OtpSender.name);
  private readonly smsEnabled: boolean;
  private readonly isProduction: boolean;

  constructor(
    private readonly mail: MailService,
    config: ConfigService<Env, true>,
  ) {
    this.smsEnabled = config.get('SMS_ENABLED', { infer: true });
    this.isProduction = config.get('NODE_ENV', { infer: true }) === 'production';
  }

  /** Throws SMS_UNAVAILABLE before a code is generated or a send is counted. */
  assertAvailable(channel: OtpTarget['channel']): void {
    if (channel === 'sms' && !this.smsEnabled && this.isProduction) {
      throw new AppError(
        ErrorCode.SMS_UNAVAILABLE,
        'SMS codes are not available yet. Please use your email address.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  async deliver(target: OtpTarget, code: string): Promise<void> {
    if (target.channel === 'email') {
      await this.mail.send({
        to: target.to,
        subject: `${code} is your Adsapp code`,
        text: `Your Adsapp verification code is ${code}. It expires in ${MINUTES} minutes.\n\nIf you didn't ask for this code, you can ignore this email.`,
        html: `<p>Your Adsapp verification code is</p><p style="font-size:28px;font-weight:bold;letter-spacing:4px">${code}</p><p>It expires in ${MINUTES} minutes. If you didn't ask for this code, you can ignore this email.</p>`,
      });
      return;
    }

    // SMS_ENABLED=true is rejected at boot until the MSG91 sender exists.
    this.logger.warn(`[SMS disabled] ${target.purpose} OTP for ${target.to}: ${code}`);
  }
}
