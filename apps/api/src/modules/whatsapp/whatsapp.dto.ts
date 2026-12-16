import {
  adjustWhatsappCreditsSchema,
  adminShopWhatsappSchema,
  adminWhatsappPackListSchema,
  adminWhatsappPackSchema,
  createWhatsappPackSchema,
  otpSentSchema,
  shopWhatsappSchema,
  updateShopWhatsappSchema,
  updateWhatsappPackSchema,
  verifyWhatsappNumberSchema,
  verifyWhatsappRechargeSchema,
  whatsappCheckoutSchema,
  whatsappHistoryQuerySchema,
  whatsappHistorySchema,
  whatsappNumberSchema,
  whatsappPackListSchema,
  whatsappRechargeSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';

// Shop owner (S-25)
export class ShopWhatsappDto extends createZodDto(shopWhatsappSchema) {}
export class UpdateShopWhatsappDto extends createZodDto(updateShopWhatsappSchema) {}
export class WhatsappNumberDto extends createZodDto(whatsappNumberSchema) {}
export class VerifyWhatsappNumberDto extends createZodDto(verifyWhatsappNumberSchema) {}
export class WhatsappCodeSentDto extends createZodDto(otpSentSchema) {}
export class WhatsappHistoryQueryDto extends createZodDto(whatsappHistoryQuerySchema) {}
export class WhatsappHistoryDto extends createZodDto(whatsappHistorySchema) {}
export class WhatsappPackListDto extends createZodDto(whatsappPackListSchema) {}
export class WhatsappRechargeDto extends createZodDto(whatsappRechargeSchema) {}
export class WhatsappCheckoutDto extends createZodDto(whatsappCheckoutSchema) {}
export class VerifyWhatsappRechargeDto extends createZodDto(verifyWhatsappRechargeSchema) {}

// Admin (A-09)
export class AdminWhatsappPackDto extends createZodDto(adminWhatsappPackSchema) {}
export class AdminWhatsappPackListDto extends createZodDto(adminWhatsappPackListSchema) {}
export class CreateWhatsappPackDto extends createZodDto(createWhatsappPackSchema) {}
export class UpdateWhatsappPackDto extends createZodDto(updateWhatsappPackSchema) {}
export class AdminShopWhatsappDto extends createZodDto(adminShopWhatsappSchema) {}
export class AdjustWhatsappCreditsDto extends createZodDto(adjustWhatsappCreditsSchema) {}
