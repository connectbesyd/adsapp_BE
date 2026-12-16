import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  AdminAccount,
  AdminAccountList,
  AdminInviteResult,
  SetupLinkSent,
} from '@adsapp/shared';
import type { Request } from 'express';
import { clientInfo } from '../../common/http/client-info';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { CurrentUser, Public, type RequestUser, Roles } from '../auth/decorators';
import { AdminAccountsService } from './admin-accounts.service';
import {
  AdminAccountDto,
  AdminAccountListDto,
  AdminInviteResultDto,
  AdminSetPasswordDto,
  InviteAdminDto,
  SetupLinkSentDto,
  UpdateAdminDto,
} from './admins.dto';

const idParam = new ParseUUIDPipe();

/**
 * Admin accounts (A-02): super admin → admin → manager → support. Each role
 * manages only the roles below it; support manages nobody. The super admin
 * itself is created only by the server script (`pnpm admin:create`).
 */
@ApiTags('admin / accounts')
@ApiBearerAuth()
@Roles('super_admin', 'admin', 'manager')
@Controller('admin/accounts')
export class AdminAccountsController {
  constructor(private readonly accounts: AdminAccountsService) {}

  @Get()
  @ApiOperation({ summary: 'Admin accounts below your role, and the roles you can give' })
  @ApiOkResponse({ type: AdminAccountListDto })
  list(@CurrentUser() actor: RequestUser): Promise<AdminAccountList> {
    return this.accounts.list(actor);
  }

  @Post()
  @ApiOperation({
    summary: 'Invite an admin',
    description:
      'Creates the account (status invited) and emails a 48-hour link to set a password. Roles: only below your own.',
  })
  @ApiCreatedResponse({ type: AdminInviteResultDto })
  @ApiForbiddenResponse({ description: 'ROLE_NOT_ALLOWED' })
  @ApiConflictResponse({ description: 'ALREADY_REGISTERED or EMAIL_IN_USE' })
  invite(
    @CurrentUser() actor: RequestUser,
    @Body() body: InviteAdminDto,
    @Req() req: Request,
  ): Promise<AdminInviteResult> {
    return this.accounts.invite(actor, body, clientInfo(req).ip);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change the name or role (only accounts and roles below your own)' })
  @ApiOkResponse({ type: AdminAccountDto })
  @ApiForbiddenResponse({ description: 'ROLE_NOT_ALLOWED' })
  update(
    @CurrentUser() actor: RequestUser,
    @Param('id', idParam) id: string,
    @Body() body: UpdateAdminDto,
    @Req() req: Request,
  ): Promise<AdminAccount> {
    return this.accounts.update(actor, id, body, clientInfo(req).ip);
  }

  @Post(':id/disable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Disable: the admin is logged out at once and cannot log in' })
  @ApiOkResponse({ type: AdminAccountDto })
  disable(
    @CurrentUser() actor: RequestUser,
    @Param('id', idParam) id: string,
    @Req() req: Request,
  ): Promise<AdminAccount> {
    return this.accounts.setEnabled(actor, id, false, clientInfo(req).ip);
  }

  @Post(':id/enable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Enable a disabled admin' })
  @ApiOkResponse({ type: AdminAccountDto })
  enable(
    @CurrentUser() actor: RequestUser,
    @Param('id', idParam) id: string,
    @Req() req: Request,
  ): Promise<AdminAccount> {
    return this.accounts.setEnabled(actor, id, true, clientInfo(req).ip);
  }

  @Post(':id/setup-link')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Resend the invite, or send a password-reset link',
    description:
      'A new link cancels the previous one. The current password keeps working until a new one is set.',
  })
  @ApiOkResponse({ type: SetupLinkSentDto })
  setupLink(
    @CurrentUser() actor: RequestUser,
    @Param('id', idParam) id: string,
    @Req() req: Request,
  ): Promise<SetupLinkSent> {
    return this.accounts.sendSetupLink(actor, id, clientInfo(req).ip);
  }
}

/** The page opened from the invite / reset email (no login). */
@ApiTags('auth / admin')
@Public()
@Controller('auth/admin')
export class AdminSetupController {
  constructor(
    private readonly accounts: AdminAccountsService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Post('setup-password')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Set the admin password from an invite or reset link',
    description:
      'Send the token from the link (#token=…). Works once. Then log in with email + password + OTP.',
  })
  @ApiNoContentResponse()
  async setPassword(@Body() body: AdminSetPasswordDto, @Req() req: Request): Promise<void> {
    const { ip } = clientInfo(req);
    await this.rateLimit.consumePerIp('admin-setup', ip, {
      limit: 20,
      windowSeconds: 600,
      perNetwork: true,
    });
    await this.accounts.setPassword(body.token, body.password, ip);
  }
}
