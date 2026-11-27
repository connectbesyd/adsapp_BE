import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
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
import { ShopPermission, type StaffCredentials, type StaffList } from '@adsapp/shared';
import {
  CurrentShop,
  CurrentUser,
  type RequestUser,
  ShopAccess,
  type ShopAccessContext,
} from '../auth/decorators';
import { AddStaffDto, StaffCredentialsDto, StaffListDto } from './shops.dto';
import { StaffService } from './staff.service';

/** Staff logins (S-18): owner only. */
@ApiTags('shop dashboard / staff')
@ApiBearerAuth()
@ShopAccess(ShopPermission.MANAGE_STAFF)
@Controller('shop/staff')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  @ApiOperation({ summary: 'Staff logins and the plan limit' })
  @ApiOkResponse({ type: StaffListDto })
  list(@CurrentShop() shop: ShopAccessContext): Promise<StaffList> {
    return this.staff.list(shop.shopId);
  }

  @Post()
  @ApiOperation({
    summary: 'Create a staff login',
    description:
      'A shop-only login with no phone or email. Returns the login ID ("ravi@<shop slug>") and a temporary password, shown only this once: the owner hands them over, and the staff member logs in at POST /auth/staff/login and chooses their own password.',
  })
  @ApiCreatedResponse({ type: StaffCredentialsDto })
  @ApiForbiddenResponse({ description: 'PLAN_LIMIT_REACHED { resource, limit, plan }' })
  @ApiConflictResponse({ description: 'STAFF_USERNAME_TAKEN { field: username }' })
  add(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Body() body: AddStaffDto,
  ): Promise<StaffCredentials> {
    return this.staff.add(shop.shopId, user.id, body);
  }

  @Post(':staffId/reset-password')
  @HttpCode(200)
  @ApiOperation({
    summary: 'New temporary password (forgotten password)',
    description:
      'Unlocks the login, logs the staff member out everywhere, and asks for a new password at their next login.',
  })
  @ApiOkResponse({ type: StaffCredentialsDto })
  resetPassword(
    @CurrentShop() shop: ShopAccessContext,
    @Param('staffId', new ParseUUIDPipe()) staffId: string,
  ): Promise<StaffCredentials> {
    return this.staff.resetPassword(shop.shopId, staffId);
  }

  @Delete(':staffId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a staff login; their access ends at once' })
  @ApiNoContentResponse()
  remove(
    @CurrentShop() shop: ShopAccessContext,
    @Param('staffId', new ParseUUIDPipe()) staffId: string,
  ): Promise<void> {
    return this.staff.remove(shop.shopId, staffId);
  }
}
