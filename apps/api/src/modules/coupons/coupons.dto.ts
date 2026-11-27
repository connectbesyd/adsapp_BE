import {
  recentRedemptionsSchema,
  redeemCodeSchema,
  redeemPreviewSchema,
  redemptionSchema,
  walletCouponSchema,
  walletQuerySchema,
  walletSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';

export class RedeemCodeDto extends createZodDto(redeemCodeSchema) {}
export class WalletQueryDto extends createZodDto(walletQuerySchema) {}

export class WalletCouponDto extends createZodDto(walletCouponSchema) {}
export class WalletDto extends createZodDto(walletSchema) {}
export class RedeemPreviewDto extends createZodDto(redeemPreviewSchema) {}
export class RedemptionDto extends createZodDto(redemptionSchema) {}
export class RecentRedemptionsDto extends createZodDto(recentRedemptionsSchema) {}
