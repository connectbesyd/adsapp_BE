import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiConflictResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthResult, OtpSent, OwnerSignupPhoneVerified } from '@adsapp/shared';
import type { Request, Response } from 'express';
import { clientInfo } from '../../common/http/client-info';
import { AuthSessionService } from './auth-session.service';
import { SIGNUP_TOKEN_TTL_SECONDS } from './auth.constants';
import {
  AuthResultDto,
  OtpSentDto,
  OwnerSignupEmailDto,
  OwnerSignupEmailVerifyDto,
  OwnerSignupPhoneDto,
  OwnerSignupPhoneVerifiedDto,
  OwnerSignupPhoneVerifyDto,
} from './auth.dto';
import { Public } from './decorators';
import { OwnerSignupService } from './owner-signup.service';

/**
 * Shop owner sign-up (S-01): phone → phone code → email → email code.
 * No Google sign-in for shop accounts. Already-registered phones/emails get
 * ALREADY_REGISTERED before any code is sent.
 */
@ApiTags('auth / owner sign-up')
@Public()
@Controller('auth/owner/signup')
export class OwnerSignupController {
  constructor(
    private readonly signup: OwnerSignupService,
    private readonly sessions: AuthSessionService,
  ) {}

  @Post('phone')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Step 1: check the phone and send a WhatsApp OTP',
    description:
      'Once this IP or network has sent many codes, answers 403 CAPTCHA_REQUIRED { siteKey }: show the Turnstile widget and send the same body again with `captchaToken`.',
  })
  @ApiOkResponse({ type: OtpSentDto })
  @ApiConflictResponse({ description: 'ALREADY_REGISTERED' })
  async phone(@Body() body: OwnerSignupPhoneDto, @Req() req: Request): Promise<OtpSent> {
    return this.signup.sendPhoneOtp(body.phone, clientInfo(req), body.captchaToken);
  }

  @Post('phone/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Step 2: verify the phone OTP; returns a sign-up token' })
  @ApiOkResponse({ type: OwnerSignupPhoneVerifiedDto })
  async verifyPhone(
    @Body() body: OwnerSignupPhoneVerifyDto,
    @Req() req: Request,
  ): Promise<OwnerSignupPhoneVerified> {
    const signupToken = await this.signup.verifyPhone(body.phone, body.code, clientInfo(req));
    return { signupToken, expiresIn: SIGNUP_TOKEN_TTL_SECONDS };
  }

  @Post('email')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Step 3: check the email and send an email OTP',
    description:
      'Once this IP or network has sent many codes, answers 403 CAPTCHA_REQUIRED { siteKey }: show the Turnstile widget and send the same body again with `captchaToken`.',
  })
  @ApiOkResponse({ type: OtpSentDto })
  @ApiConflictResponse({ description: 'ALREADY_REGISTERED or EMAIL_IN_USE' })
  async email(@Body() body: OwnerSignupEmailDto, @Req() req: Request): Promise<OtpSent> {
    return this.signup.sendEmailOtp(
      body.signupToken,
      body.email,
      clientInfo(req),
      body.captchaToken,
    );
  }

  @Post('email/verify')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Step 4: verify the email OTP, create the owner account and log in',
    description: 'Sets the refresh cookie. Next: the shop details wizard.',
  })
  @ApiOkResponse({ type: AuthResultDto })
  async verifyEmail(
    @Body() body: OwnerSignupEmailVerifyDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResult> {
    const outcome = await this.signup.verifyEmail(
      body.signupToken,
      body.email,
      body.code,
      clientInfo(req),
    );
    return this.sessions.complete(res, 'user', outcome);
  }
}
