import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  type AdminActionResult,
  type AdminPaymentPage,
  type AdminPackage,
  type AdminPlan,
  type AdminPlanList,
  type AdminSubscription,
  type AdminSubscriptionPage,
  ErrorCode,
  type PlanCode,
  type PlatformSettings,
  type RevenueReport,
} from '@adsapp/shared';
import type { Request, Response } from 'express';
import { AppError } from '../../common/errors/app-error';
import { clientInfo } from '../../common/http/client-info';
import { SettingsService } from '../../common/settings/settings.service';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { BillingAdminService } from './billing-admin.service';
import {
  AdminActionResultDto,
  AdminCancelSubscriptionDto,
  AdminPackageDto,
  AdminPaymentPageDto,
  AdminPaymentQueryDto,
  AdminPlanDto,
  AdminPlanListDto,
  AdminSubscriptionDto,
  AdminSubscriptionPageDto,
  AdminSubscriptionQueryDto,
  ExtendSubscriptionDto,
  GrantSubscriptionDto,
  PlatformSettingsDto,
  RefundDto,
  RevenueQueryDto,
  RevenueReportDto,
  UpdatePackageDto,
  UpdatePlanDto,
  UpdatePlatformSettingsDto,
} from './billing.dto';
import { RevenueService } from './revenue.service';

const ALL = ['super_admin', 'admin', 'manager', 'support'] as const;
const MONEY_REQUESTERS = ['super_admin', 'admin', 'manager'] as const;
const uuid = () => new ParseUUIDPipe();
const ip = (req: Request) => clientInfo(req).ip;

/**
 * Billing in the admin panel: plans and settings (A-09), subscriptions
 * (A-06), payments and refunds (A-07), revenue (A-08). Prices, limits,
 * settings and manual grants are the super admin's; refunds, extensions and
 * cancellations by an admin or manager become approval requests (A-15).
 */
@ApiTags('admin / billing')
@ApiBearerAuth()
@Controller('admin')
export class AdminBillingController {
  constructor(
    private readonly billing: BillingAdminService,
    private readonly settings: SettingsService,
    private readonly revenue: RevenueService,
  ) {}

  @Roles(...ALL)
  @Get('plans')
  @ApiOperation({ summary: 'Plans with prices, limits and flags, and the platform settings' })
  @ApiOkResponse({ type: AdminPlanListDto })
  plans(): Promise<AdminPlanList> {
    return this.billing.plans();
  }

  @Roles('super_admin')
  @Patch('plans/:code')
  @ApiOperation({
    summary: 'Change a plan (super admin)',
    description:
      'Lowering a limit never deletes anything. A new price applies to new subscriptions (a new Razorpay plan is made). Free stays at ₹0 with no offers, coupons or banners.',
  })
  @ApiOkResponse({ type: AdminPlanDto })
  updatePlan(
    @CurrentUser() actor: RequestUser,
    @Param('code', new ParseEnumPipe(['free', 'basic', 'premium'])) code: PlanCode,
    @Body() body: UpdatePlanDto,
    @Req() req: Request,
  ): Promise<AdminPlan> {
    return this.billing.updatePlan(actor.id, code, body, ip(req));
  }

  @Roles('super_admin')
  @Patch('packages/:code')
  @ApiOperation({
    summary: 'Change a package: name, monthly price excl. GST, on sale, order (super admin)',
    description:
      'A new price applies to new subscriptions (a new Razorpay plan is made). Free stays at ₹0 and on sale. A package with price 0 can’t be bought.',
  })
  @ApiOkResponse({ type: AdminPackageDto })
  updatePackage(
    @CurrentUser() actor: RequestUser,
    @Param('code') code: string,
    @Body() body: UpdatePackageDto,
    @Req() req: Request,
  ): Promise<AdminPackage> {
    return this.billing.updatePackage(actor.id, code, body, ip(req));
  }

  @Roles(...ALL)
  @Get('settings')
  @ApiOperation({ summary: 'Delivery add-on and banner slot prices, grace days, notification cap' })
  @ApiOkResponse({ type: PlatformSettingsDto })
  getSettings(): Promise<PlatformSettings> {
    return this.settings.get();
  }

  @Roles('super_admin')
  @Patch('settings')
  @ApiOperation({ summary: 'Change platform settings (super admin)' })
  @ApiOkResponse({ type: PlatformSettingsDto })
  updateSettings(
    @CurrentUser() actor: RequestUser,
    @Body() body: UpdatePlatformSettingsDto,
    @Req() req: Request,
  ): Promise<PlatformSettings> {
    return this.settings.update(actor.id, body, ip(req));
  }

  @Roles(...ALL)
  @Get('subscriptions')
  @ApiOperation({
    summary: 'Subscriptions (A-06)',
    description:
      'view=expiring: ends or renews in 7 days; view=payment_failed: renewal failed (past due).',
  })
  @ApiOkResponse({ type: AdminSubscriptionPageDto })
  subscriptions(@Query() q: AdminSubscriptionQueryDto): Promise<AdminSubscriptionPage> {
    return this.billing.subscriptions(q);
  }

  @Roles('super_admin')
  @Post('subscriptions/grant')
  @ApiOperation({
    summary: 'Give a package for N days without Razorpay (super admin)',
    description: 'For shops while Razorpay KYC is pending, or as goodwill. No auto-renewal.',
  })
  @ApiCreatedResponse({ type: AdminSubscriptionDto })
  grant(
    @CurrentUser() actor: RequestUser,
    @Body() body: GrantSubscriptionDto,
    @Req() req: Request,
  ): Promise<AdminSubscription> {
    return this.billing.grant(actor.id, body, ip(req));
  }

  @Roles(...MONEY_REQUESTERS)
  @Post('subscriptions/:id/extend')
  @HttpCode(200)
  @ApiOperation({ summary: 'Extend by N days (super admin; admin/manager: approval request)' })
  @ApiOkResponse({ type: AdminActionResultDto })
  extend(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: ExtendSubscriptionDto,
    @Req() req: Request,
  ): Promise<AdminActionResult> {
    return this.billing.extend(actor, id, body, ip(req));
  }

  @Roles(...MONEY_REQUESTERS)
  @Post('subscriptions/:id/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Cancel now or at period end (super admin; admin/manager: approval request)',
  })
  @ApiOkResponse({ type: AdminActionResultDto })
  cancel(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminCancelSubscriptionDto,
    @Req() req: Request,
  ): Promise<AdminActionResult> {
    return this.billing.cancel(actor, id, body, ip(req));
  }

  @Roles(...ALL)
  @Get('payments')
  @ApiOperation({ summary: 'Every payment (A-07): shop, purpose, amount, GST, method, status' })
  @ApiOkResponse({ type: AdminPaymentPageDto })
  payments(@Query() q: AdminPaymentQueryDto): Promise<AdminPaymentPage> {
    return this.billing.payments(q);
  }

  @Roles(...MONEY_REQUESTERS)
  @Post('payments/:id/refund')
  @HttpCode(200)
  @ApiOperation({ summary: 'Refund all or part (super admin; admin/manager: approval request)' })
  @ApiOkResponse({ type: AdminActionResultDto })
  refund(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: RefundDto,
    @Req() req: Request,
  ): Promise<AdminActionResult> {
    return this.billing.refund(actor, id, body, ip(req));
  }

  @Roles(...ALL)
  @Get('revenue')
  @ApiOperation({
    summary: 'Revenue by day, month, plan, district or state (A-08); format=csv to export',
    description: 'Support can view but not export (PRD §3).',
  })
  @ApiOkResponse({ type: RevenueReportDto })
  async revenueReport(
    @CurrentUser() actor: RequestUser,
    @Query() q: RevenueQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RevenueReport | string> {
    const report = await this.revenue.report(q);
    if (q.format !== 'csv') return report;
    if (actor.role === 'support') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Support can’t export reports.',
        HttpStatus.FORBIDDEN,
      );
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="adsapp-revenue-${q.groupBy}-${report.from}-${report.to}.csv"`,
    );
    return this.revenue.csv(report);
  }
}
