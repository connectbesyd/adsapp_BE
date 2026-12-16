import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AdminChallenge, AuthResult } from '@adsapp/shared';
import type { Request, Response } from 'express';
import { clientInfo } from '../../common/http/client-info';
import { AdminAuthService } from './admin-auth.service';
import { AuthSessionService } from './auth-session.service';
import { COOKIES } from './auth.constants';
import { AdminChallengeDto, AdminLoginDto, AdminLoginVerifyDto, AuthResultDto } from './auth.dto';
import { Public } from './decorators';

/** Admin panel login (A-01): email + password, then email OTP. */
@ApiTags('auth / admin')
@Public()
@Controller('auth/admin')
export class AdminAuthController {
  constructor(
    private readonly adminAuth: AdminAuthService,
    private readonly sessions: AuthSessionService,
  ) {}

  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Step 1: email + password; emails an OTP' })
  @ApiOkResponse({ type: AdminChallengeDto })
  login(@Body() body: AdminLoginDto, @Req() req: Request): Promise<AdminChallenge> {
    return this.adminAuth.login(body.email, body.password, clientInfo(req), body.captchaToken);
  }

  @Post('login/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Step 2: verify the OTP; sets the admin refresh cookie' })
  @ApiOkResponse({ type: AuthResultDto })
  async verify(
    @Body() body: AdminLoginVerifyDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResult> {
    const outcome = await this.adminAuth.verify(body.challengeId, body.code, clientInfo(req));
    return this.sessions.complete(res, 'admin', outcome);
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiCookieAuth(COOKIES.ADMIN_REFRESH)
  @ApiOperation({
    summary: 'New access token from the admin refresh cookie',
    description: 'Fails after ADMIN_IDLE_TIMEOUT (1 hour) without a refresh: idle logout.',
  })
  @ApiOkResponse({ type: AuthResultDto })
  refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<AuthResult> {
    return this.sessions.refresh(req, res, 'admin');
  }

  @Post('logout')
  @HttpCode(204)
  @ApiCookieAuth(COOKIES.ADMIN_REFRESH)
  @ApiNoContentResponse()
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    return this.sessions.logout(req, res, 'admin');
  }
}
