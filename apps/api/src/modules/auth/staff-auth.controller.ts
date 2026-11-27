import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthResult } from '@adsapp/shared';
import type { Request, Response } from 'express';
import { clientInfo } from '../../common/http/client-info';
import { AuthSessionService } from './auth-session.service';
import { COOKIES } from './auth.constants';
import { AuthResultDto, StaffChangePasswordDto, StaffLoginDto } from './auth.dto';
import { CurrentUser, Public, type RequestUser, Roles } from './decorators';
import { StaffAuthService } from './staff-auth.service';

/**
 * Staff login (S-18): the login ID and password made by the shop owner. Uses
 * its own refresh cookie, so the person's customer login in the same browser
 * stays open.
 */
@ApiTags('auth / staff')
@Controller('auth/staff')
export class StaffAuthController {
  constructor(
    private readonly staffAuth: StaffAuthService,
    private readonly sessions: AuthSessionService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Log in with the staff login ID and password',
    description:
      'With a temporary password (new login or owner reset) this answers PASSWORD_CHANGE_REQUIRED (403): ask for a new password and send the same body again with `newPassword` and `consent: true`. Sets the staff refresh cookie.',
  })
  @ApiOkResponse({ type: AuthResultDto })
  @ApiUnauthorizedResponse({
    description: 'INVALID_CREDENTIALS (unknown login ID or wrong password)',
  })
  @ApiForbiddenResponse({
    description: 'PASSWORD_CHANGE_REQUIRED, STAFF_DISABLED, ACCOUNT_BLOCKED',
  })
  async login(
    @Body() body: StaffLoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResult> {
    const outcome = await this.staffAuth.login(body, clientInfo(req));
    return this.sessions.complete(res, 'staff', outcome);
  }

  @Post('password')
  @HttpCode(200)
  @ApiBearerAuth()
  @Roles('staff')
  @ApiOperation({
    summary: 'Change my staff password',
    description: 'Logs out every other device and returns a fresh session.',
  })
  @ApiOkResponse({ type: AuthResultDto })
  async changePassword(
    @CurrentUser() user: RequestUser,
    @Body() body: StaffChangePasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResult> {
    const outcome = await this.staffAuth.changePassword(
      user.id,
      body.currentPassword,
      body.newPassword,
      clientInfo(req),
    );
    return this.sessions.complete(res, 'staff', outcome);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiCookieAuth(COOKIES.STAFF_REFRESH)
  @ApiOperation({ summary: 'New access token from the staff refresh cookie' })
  @ApiOkResponse({ type: AuthResultDto })
  refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<AuthResult> {
    return this.sessions.refresh(req, res, 'staff');
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  @ApiCookieAuth(COOKIES.STAFF_REFRESH)
  @ApiNoContentResponse()
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    return this.sessions.logout(req, res, 'staff');
  }
}
