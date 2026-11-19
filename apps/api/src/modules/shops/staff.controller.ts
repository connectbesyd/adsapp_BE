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
import { ShopPermission, type StaffList, type StaffMember } from '@adsapp/shared';
import {
  CurrentShop,
  CurrentUser,
  type RequestUser,
  ShopAccess,
  type ShopAccessContext,
} from '../auth/decorators';
import { AddStaffDto, StaffListDto, StaffMemberDto } from './shops.dto';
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
    summary: 'Add a staff login by phone or email',
    description: 'The staff member then logs in with that phone or email by OTP.',
  })
  @ApiCreatedResponse({ type: StaffMemberDto })
  @ApiForbiddenResponse({ description: 'PLAN_LIMIT_REACHED { resource, limit, plan }' })
  @ApiConflictResponse({ description: 'STAFF_NOT_ELIGIBLE' })
  add(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Body() body: AddStaffDto,
  ): Promise<StaffMember> {
    return this.staff.add(shop.shopId, user.id, body);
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
