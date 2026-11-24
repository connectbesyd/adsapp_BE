import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  type AdminArea,
  adminAreaSchema,
  type AdminCategory,
  adminCategorySchema,
  type AdminCity,
  adminCitySchema,
  type AdminOverview,
  adminOverviewSchema,
  adminReasonSchema,
  type AdminShopDetail,
  adminShopDetailSchema,
  adminShopEditSchema,
  type AdminShopPage,
  adminShopPageSchema,
  adminShopQuerySchema,
  type AdminUserDetail,
  adminUserDetailSchema,
  type AdminUserPage,
  adminUserPageSchema,
  adminUserQuerySchema,
  areaInputSchema,
  categoryInputSchema,
  cityInputSchema,
  type LookupResult,
  lookupQuerySchema,
  lookupResultSchema,
  type NewShops,
  newShopsSchema,
  reportOptionSchema,
  shopRestoreSchema,
  shopStatusActionSchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { clientInfo } from '../../common/http/client-info';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { AdminOverviewService } from './admin-overview.service';
import { AdminPlacesService } from './admin-places.service';
import { AdminShopsService } from './admin-shops.service';
import { AdminUsersService } from './admin-users.service';

class AdminOverviewDto extends createZodDto(adminOverviewSchema) {}
class AdminShopQueryDto extends createZodDto(adminShopQuerySchema) {}
class AdminShopPageDto extends createZodDto(adminShopPageSchema) {}
class AdminNewShopsDto extends createZodDto(newShopsSchema) {}
class AdminShopDetailDto extends createZodDto(adminShopDetailSchema) {}
class AdminShopStatusDto extends createZodDto(shopStatusActionSchema) {}
class AdminShopRestoreDto extends createZodDto(shopRestoreSchema) {}
class AdminShopEditDto extends createZodDto(adminShopEditSchema) {}
class AdminUserQueryDto extends createZodDto(adminUserQuerySchema) {}
class AdminUserPageDto extends createZodDto(adminUserPageSchema) {}
class AdminUserDetailDto extends createZodDto(adminUserDetailSchema) {}
class AdminReasonDto extends createZodDto(adminReasonSchema) {}
class AdminReportOptionDto extends createZodDto(reportOptionSchema) {}
class AdminLookupQueryDto extends createZodDto(lookupQuerySchema) {}
class AdminLookupResultDto extends createZodDto(lookupResultSchema) {}
class AdminCityInputDto extends createZodDto(cityInputSchema) {}
class AdminCityDto extends createZodDto(adminCitySchema) {}
class AdminCityListDto extends createZodDto(z.object({ cities: z.array(adminCitySchema) })) {}
class AdminAreaInputDto extends createZodDto(areaInputSchema) {}
class AdminAreaDto extends createZodDto(adminAreaSchema) {}
class AdminAreaListDto extends createZodDto(z.object({ areas: z.array(adminAreaSchema) })) {}
class AdminCategoryInputDto extends createZodDto(categoryInputSchema) {}
class AdminCategoryDto extends createZodDto(adminCategorySchema) {}
class AdminCategoryListDto extends createZodDto(
  z.object({ categories: z.array(adminCategorySchema) }),
) {}

const ALL = ['super_admin', 'admin', 'manager', 'support'] as const;
const MANAGERS = ['super_admin', 'admin', 'manager'] as const;
const uuid = () => new ParseUUIDPipe();
const ip = (req: Request) => clientInfo(req).ip;

/** Overview (A-03) and look-up (A-13). */
@ApiTags('admin / overview')
@ApiBearerAuth()
@Roles(...ALL)
@Controller('admin')
export class AdminOverviewController {
  constructor(private readonly overview: AdminOverviewService) {}

  @Get('overview')
  @ApiOperation({
    summary: 'Dashboard numbers: shops, subscriptions, revenue, orders, coupons, tickets, reports',
  })
  @ApiOkResponse({ type: AdminOverviewDto })
  get(): Promise<AdminOverview> {
    return this.overview.overview();
  }

  @Get('lookup')
  @ApiOperation({
    summary: 'Find orders, coupons and users by order number, coupon code, phone, email or id',
  })
  @ApiOkResponse({ type: AdminLookupResultDto })
  lookup(
    @CurrentUser() actor: RequestUser,
    @Query() q: AdminLookupQueryDto,
  ): Promise<LookupResult> {
    return this.overview.lookup(actor, q.q);
  }
}

/** New shop monitoring (A-04) and the shops directory (A-05). */
@ApiTags('admin / shops')
@ApiBearerAuth()
@Controller('admin/shops')
export class AdminShopsController {
  constructor(private readonly shops: AdminShopsService) {}

  @Roles(...ALL)
  @Get()
  @ApiOperation({
    summary: 'Search and filter shops by name, owner contact, status, plan, area, category',
  })
  @ApiOkResponse({ type: AdminShopPageDto })
  list(@CurrentUser() actor: RequestUser, @Query() q: AdminShopQueryDto): Promise<AdminShopPage> {
    return this.shops.list(actor, q);
  }

  @Roles(...ALL)
  @Get('new')
  @ApiOperation({
    summary: 'Waiting to go live (first), live in the last 7 days',
  })
  @ApiOkResponse({ type: AdminNewShopsDto })
  newShops(@CurrentUser() actor: RequestUser): Promise<NewShops> {
    return this.shops.newShops(actor);
  }

  @Roles(...ALL)
  @Get(':id')
  @ApiOperation({ summary: 'Shop profile, subscriptions and counts' })
  @ApiOkResponse({ type: AdminShopDetailDto })
  detail(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
  ): Promise<AdminShopDetail> {
    return this.shops.detail(actor, id);
  }

  @Roles(...ALL)
  @Patch(':id')
  @ApiOperation({ summary: "Edit the shop's details on the owner's request (logged)" })
  @ApiOkResponse({ type: AdminShopDetailDto })
  edit(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminShopEditDto,
    @Req() req: Request,
  ): Promise<AdminShopDetail> {
    return this.shops.edit(actor, id, body, ip(req));
  }

  @Roles(...MANAGERS)
  @Post(':id/pause')
  @HttpCode(200)
  @ApiOperation({ summary: 'Pause with a reason; the owner is told' })
  @ApiOkResponse({ type: AdminShopDetailDto })
  pause(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminShopStatusDto,
    @Req() req: Request,
  ): Promise<AdminShopDetail> {
    return this.shops.setStatus(actor, id, 'pause', body.reason, ip(req));
  }

  @Roles(...MANAGERS)
  @Post(':id/suspend')
  @HttpCode(200)
  @ApiOperation({ summary: 'Suspend (fraud, banned items) with a reason' })
  @ApiOkResponse({ type: AdminShopDetailDto })
  suspend(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminShopStatusDto,
    @Req() req: Request,
  ): Promise<AdminShopDetail> {
    return this.shops.setStatus(actor, id, 'suspend', body.reason, ip(req));
  }

  @Roles(...MANAGERS)
  @Post(':id/restore')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Restore a paused or suspended shop (live at once if it was published)',
  })
  @ApiOkResponse({ type: AdminShopDetailDto })
  restore(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminShopRestoreDto,
    @Req() req: Request,
  ): Promise<AdminShopDetail> {
    return this.shops.setStatus(actor, id, 'restore', body.reason ?? null, ip(req));
  }
}

/** Customers, owners and staff (A-12). */
@ApiTags('admin / users')
@ApiBearerAuth()
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  @Roles(...ALL)
  @Get()
  @ApiOperation({ summary: 'Search users by name, phone or email' })
  @ApiOkResponse({ type: AdminUserPageDto })
  list(@CurrentUser() actor: RequestUser, @Query() q: AdminUserQueryDto): Promise<AdminUserPage> {
    return this.users.list(actor, q);
  }

  @Roles(...ALL)
  @Get(':id')
  @ApiOperation({ summary: 'User with recent orders, coupons and follows' })
  @ApiOkResponse({ type: AdminUserDetailDto })
  detail(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
  ): Promise<AdminUserDetail> {
    return this.users.detail(actor, id);
  }

  @Roles(...MANAGERS)
  @Post(':id/block')
  @HttpCode(200)
  @ApiOperation({ summary: 'Block (logs them out at once)' })
  @ApiOkResponse({ type: AdminUserDetailDto })
  block(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminReasonDto,
    @Req() req: Request,
  ): Promise<AdminUserDetail> {
    return this.users.setBlocked(actor, id, true, body.reason, ip(req));
  }

  @Roles(...MANAGERS)
  @Post(':id/unblock')
  @HttpCode(200)
  @ApiOperation({ summary: 'Unblock' })
  @ApiOkResponse({ type: AdminUserDetailDto })
  unblock(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminReasonDto,
    @Req() req: Request,
  ): Promise<AdminUserDetail> {
    return this.users.setBlocked(actor, id, false, body.reason, ip(req));
  }

  @Roles(...MANAGERS)
  @Post(':id/delete')
  @HttpCode(204)
  @ApiOperation({
    summary: "Delete on the user's request: removes personal data (not shop owners)",
  })
  @ApiNoContentResponse()
  remove(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminReasonDto,
    @Req() req: Request,
  ): Promise<void> {
    return this.users.remove(actor, id, body.reason, ip(req));
  }

  @Roles(...MANAGERS)
  @Post(':id/report-option')
  @HttpCode(200)
  @ApiOperation({ summary: 'Give back (or take away) the report option' })
  @ApiOkResponse({ type: AdminUserDetailDto })
  reportOption(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminReportOptionDto,
    @Req() req: Request,
  ): Promise<AdminUserDetail> {
    return this.users.setReportOption(actor, id, body.allowed, ip(req));
  }
}

/** Cities, areas and categories (A-10). Managers and above; support can view. */
@ApiTags('admin / places')
@ApiBearerAuth()
@Controller('admin')
export class AdminPlacesController {
  constructor(private readonly places: AdminPlacesService) {}

  @Roles(...ALL)
  @Get('cities')
  @ApiOkResponse({ type: AdminCityListDto })
  async cities(): Promise<{ cities: AdminCity[] }> {
    return { cities: await this.places.cities() };
  }

  @Roles(...MANAGERS)
  @Post('cities')
  @ApiCreatedResponse({ type: AdminCityDto })
  createCity(
    @CurrentUser() actor: RequestUser,
    @Body() body: AdminCityInputDto,
    @Req() req: Request,
  ): Promise<AdminCity> {
    return this.places.saveCity(actor.id, null, body, ip(req));
  }

  @Roles(...MANAGERS)
  @Put('cities/:id')
  @ApiOkResponse({ type: AdminCityDto })
  updateCity(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminCityInputDto,
    @Req() req: Request,
  ): Promise<AdminCity> {
    return this.places.saveCity(actor.id, id, body, ip(req));
  }

  @Roles(...ALL)
  @Get('areas')
  @ApiOkResponse({ type: AdminAreaListDto })
  async areas(): Promise<{ areas: AdminArea[] }> {
    return { areas: await this.places.areas() };
  }

  @Roles(...MANAGERS)
  @Post('areas')
  @ApiOperation({ summary: 'Add a service area: centre point and radius' })
  @ApiCreatedResponse({ type: AdminAreaDto })
  createArea(
    @CurrentUser() actor: RequestUser,
    @Body() body: AdminAreaInputDto,
    @Req() req: Request,
  ): Promise<AdminArea> {
    return this.places.saveArea(actor.id, null, body, ip(req));
  }

  @Roles(...MANAGERS)
  @Put('areas/:id')
  @ApiOkResponse({ type: AdminAreaDto })
  updateArea(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminAreaInputDto,
    @Req() req: Request,
  ): Promise<AdminArea> {
    return this.places.saveArea(actor.id, id, body, ip(req));
  }

  @Roles(...ALL)
  @Get('categories')
  @ApiOkResponse({ type: AdminCategoryListDto })
  async categories(): Promise<{ categories: AdminCategory[] }> {
    return { categories: await this.places.categories() };
  }

  @Roles(...MANAGERS)
  @Post('categories')
  @ApiCreatedResponse({ type: AdminCategoryDto })
  createCategory(
    @CurrentUser() actor: RequestUser,
    @Body() body: AdminCategoryInputDto,
    @Req() req: Request,
  ): Promise<AdminCategory> {
    return this.places.saveCategory(actor.id, null, body, ip(req));
  }

  @Roles(...MANAGERS)
  @Put('categories/:id')
  @ApiOkResponse({ type: AdminCategoryDto })
  updateCategory(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminCategoryInputDto,
    @Req() req: Request,
  ): Promise<AdminCategory> {
    return this.places.saveCategory(actor.id, id, body, ip(req));
  }
}
