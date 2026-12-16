import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ErrorCode } from '@adsapp/shared';
import { AppError } from '../../../common/errors/app-error';
import { MailService } from '../../../infra/mail/mail.module';
import { WhatsappApiError, WhatsappClient } from '../../../infra/whatsapp/whatsapp.client';
import { OTP } from '../auth.constants';
import type { OtpTarget } from './otp.service';

const MINUTES = OTP.TTL_SECONDS / 60;

/**
 * Delivers OTPs. Email goes through SMTP. Phone codes (login, owner sign-up,
 * contact change, account deletion, a shop's alert number) go by WhatsApp
 * with the Cloud API's authentication template; there is no SMS. With
 * WhatsApp off, phone codes are written to the log outside production and
 * refused in production (WHATSAPP_UNAVAILABLE: use email where there is one).
 */
@Injectable()
export class OtpSender {
  private readonly logger = new Logger(OtpSender.name);

  constructor(
    private readonly mail: MailService,
    private readonly whatsapp: WhatsappClient,
  ) {}

  /** Throws WHATSAPP_UNAVAILABLE before a code is generated or a send is counted. */
  assertAvailable(channel: OtpTarget['channel']): void {
    if (channel === 'whatsapp' && !this.whatsapp.available) throw whatsappUnavailable();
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

    try {
      await this.whatsapp.sendCode(target.to, code);
    } catch (error) {
      if (error instanceof WhatsappApiError && error.badRecipient) {
        throw new AppError(
          ErrorCode.VALIDATION_FAILED,
          "We couldn't send a WhatsApp code to this number. Check that it uses WhatsApp.",
          HttpStatus.BAD_REQUEST,
          { issues: [{ path: 'phone', message: 'Not reachable on WhatsApp' }] },
        );
      }
      // Template or account problems are ours, not the user's number.
      this.logger.error(
        `WhatsApp ${target.purpose} code failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw whatsappUnavailable();
    }
  }
}

function whatsappUnavailable(): AppError {
  return new AppError(
    ErrorCode.WHATSAPP_UNAVAILABLE,
    "We can't send WhatsApp codes right now. Try again in a few minutes.",
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}
