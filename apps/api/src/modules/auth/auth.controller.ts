import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { type AuthResult, type AuthUser, ErrorCode, type OtpSent } from '@adsapp/shared';
import type { Request, Response } from 'express';
import { ZodValidationPipe } from 'nestjs-zod';
import { AppError } from '../../common/errors/app-error';
import { clientInfo } from '../../common/http/client-info';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { authUserSelect } from './auth-result';
import { AuthSessionService } from './auth-session.service';
import { COOKIES } from './auth.constants';
import {
  AuthResultDto,
  AuthUserDto,
  GoogleLoginDto,
  type OtpSendBody,
  OtpSendDto,
  OtpSentDto,
  type OtpVerifyBody,
  OtpVerifyDto,
} from './auth.dto';
import { CurrentUser, Public, type RequestUser } from './decorators';
import { UserAuthService } from './user-auth.service';

/** End-user and shop-owner login by phone OTP, email OTP or Google (U-11). */
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly userAuth: UserAuthService,
    private readonly sessions: AuthSessionService,
    private readonly prisma: PrismaService,
  ) {}

  @Public()
  @Post('otp/send')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send a login OTP by WhatsApp or email',
    description:
      'Once this IP or network has sent many codes, answers 403 CAPTCHA_REQUIRED { siteKey }: show the Turnstile widget and send the same body again with `captchaToken`.',
  })
  @ApiBody({ type: OtpSendDto })
  @ApiOkResponse({ type: OtpSentDto })
  async sendOtp(
    @Body(new ZodValidationPipe(OtpSendDto)) body: OtpSendBody,
    @Req() req: Request,
  ): Promise<OtpSent> {
    const contact =
      body.channel === 'whatsapp'
        ? { channel: body.channel, phone: body.phone }
        : { channel: body.channel, email: body.email };
    return this.userAuth.sendOtp(contact, clientInfo(req), body.captchaToken);
  }

  @Public()
  @Post('otp/verify')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Verify the OTP and log in',
    description: 'Creates the account on first login. Sets the refresh cookie.',
  })
  @ApiBody({ type: OtpVerifyDto })
  @ApiOkResponse({ type: AuthResultDto })
  async verifyOtp(
    @Body(new ZodValidationPipe(OtpVerifyDto)) body: OtpVerifyBody,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResult> {
    const contact =
      body.channel === 'whatsapp'
        ? { channel: body.channel, phone: body.phone }
        : { channel: body.channel, email: body.email };
    const outcome = await this.userAuth.verifyOtp(contact, body.code, clientInfo(req));
    return this.sessions.complete(res, 'user', outcome);
  }

  @Public()
  @Post('google')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Continue with Google',
    description:
      'Send the ID token (`credential`) from Google Identity Services. Logs in the account with this Google id or email, or creates one. Sets the refresh cookie.',
  })
  @ApiOkResponse({ type: AuthResultDto })
  async google(
    @Body() body: GoogleLoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResult> {
    const outcome = await this.userAuth.loginWithGoogle(body.idToken, clientInfo(req));
    return this.sessions.complete(res, 'user', outcome);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiCookieAuth(COOKIES.USER_REFRESH)
  @ApiOperation({
    summary: 'New access token from the refresh cookie',
    description: 'Rotates the refresh cookie. Call on app start and after TOKEN_EXPIRED.',
  })
  @ApiOkResponse({ type: AuthResultDto })
  refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<AuthResult> {
    return this.sessions.refresh(req, res, 'user');
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  @ApiCookieAuth(COOKIES.USER_REFRESH)
  @ApiNoContentResponse()
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    return this.sessions.logout(req, res, 'user');
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'The logged-in user',
    description: 'ACCOUNT_BLOCKED (403) once the account is disabled, even with a valid token.',
  })
  @ApiOkResponse({ type: AuthUserDto })
  async me(@CurrentUser() user: RequestUser): Promise<AuthUser> {
    const { status, ...me } = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { ...authUserSelect, status: true },
    });
    if (status !== 'active') {
      throw new AppError(
        ErrorCode.ACCOUNT_BLOCKED,
        'This account is disabled.',
        HttpStatus.FORBIDDEN,
      );
    }
    return me;
  }
}
