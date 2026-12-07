import {
  adminActionResultSchema,
  adminCancelSubscriptionSchema,
  adminPackageSchema,
  adminPaymentPageSchema,
  adminPaymentQuerySchema,
  adminPlanListSchema,
  adminPlanSchema,
  adminSubscriptionPageSchema,
  adminSubscriptionQuerySchema,
  adminSubscriptionSchema,
  billingOverviewSchema,
  checkoutSchema,
  extendSubscriptionSchema,
  grantSubscriptionSchema,
  planListSchema,
  platformSettingsSchema,
  refundSchema,
  revenueQuerySchema,
  revenueReportSchema,
  shopPaymentListSchema,
  subscribeSchema,
  updatePackageSchema,
  updatePlanSchema,
  updatePlatformSettingsSchema,
  verifyPaymentSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';

// Shop owner
export class BillingOverviewDto extends createZodDto(billingOverviewSchema) {}
export class SubscribeDto extends createZodDto(subscribeSchema) {}
export class CheckoutDto extends createZodDto(checkoutSchema) {}
export class VerifyPaymentDto extends createZodDto(verifyPaymentSchema) {}
export class ShopPaymentListDto extends createZodDto(shopPaymentListSchema) {}
export class PlanListDto extends createZodDto(planListSchema) {}

// Admin
export class AdminPlanListDto extends createZodDto(adminPlanListSchema) {}
export class AdminPlanDto extends createZodDto(adminPlanSchema) {}
export class UpdatePlanDto extends createZodDto(updatePlanSchema) {}
export class PlatformSettingsDto extends createZodDto(platformSettingsSchema) {}
export class UpdatePlatformSettingsDto extends createZodDto(updatePlatformSettingsSchema) {}
export class AdminSubscriptionQueryDto extends createZodDto(adminSubscriptionQuerySchema) {}
export class AdminSubscriptionPageDto extends createZodDto(adminSubscriptionPageSchema) {}
export class AdminSubscriptionDto extends createZodDto(adminSubscriptionSchema) {}
export class GrantSubscriptionDto extends createZodDto(grantSubscriptionSchema) {}
export class ExtendSubscriptionDto extends createZodDto(extendSubscriptionSchema) {}
export class AdminCancelSubscriptionDto extends createZodDto(adminCancelSubscriptionSchema) {}
export class AdminPaymentQueryDto extends createZodDto(adminPaymentQuerySchema) {}
export class AdminPaymentPageDto extends createZodDto(adminPaymentPageSchema) {}
export class RefundDto extends createZodDto(refundSchema) {}
export class AdminActionResultDto extends createZodDto(adminActionResultSchema) {}
export class RevenueQueryDto extends createZodDto(revenueQuerySchema) {}
export class RevenueReportDto extends createZodDto(revenueReportSchema) {}

// Packages (A-09)
export class AdminPackageDto extends createZodDto(adminPackageSchema) {}
export class UpdatePackageDto extends createZodDto(updatePackageSchema) {}
