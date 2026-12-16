import {
  addStaffSchema,
  deliverySettingsSchema,
  shopDeliverySchema,
  ownerShopSchema,
  publishShopSchema,
  createShopSchema,
  shopBasicsSchema,
  shopContactSchema,
  shopSocialSchema,
  shopLocationSchema,
  shopPhotosSchema,
  shopStatusCardSchema,
  shopUploadSchema,
  staffCredentialsSchema,
  staffListSchema,
  staffMemberSchema,
  uploadConfirmSchema,
  uploadTicketSchema,
  mediaSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';

// Request bodies
export class ShopBasicsDto extends createZodDto(shopBasicsSchema) {}
export class CreateShopDto extends createZodDto(createShopSchema) {}
export class ShopLocationDto extends createZodDto(shopLocationSchema) {}
export class ShopPhotosDto extends createZodDto(shopPhotosSchema) {}
export class ShopContactDto extends createZodDto(shopContactSchema) {}
export class ShopSocialDto extends createZodDto(shopSocialSchema) {}
export class ShopDeliveryDto extends createZodDto(shopDeliverySchema) {}
export class PublishShopDto extends createZodDto(publishShopSchema) {}
export class ShopUploadDto extends createZodDto(shopUploadSchema) {}
export class UploadConfirmDto extends createZodDto(uploadConfirmSchema) {}
export class AddStaffDto extends createZodDto(addStaffSchema) {}

// Responses (OpenAPI only)
export class OwnerShopDto extends createZodDto(ownerShopSchema) {}
export class ShopStatusCardDto extends createZodDto(shopStatusCardSchema) {}
export class UploadTicketDto extends createZodDto(uploadTicketSchema) {}
export class MediaDto extends createZodDto(mediaSchema) {}
export class StaffListDto extends createZodDto(staffListSchema) {}
export class StaffMemberDto extends createZodDto(staffMemberSchema) {}
export class StaffCredentialsDto extends createZodDto(staffCredentialsSchema) {}
export class DeliverySettingsDto extends createZodDto(deliverySettingsSchema) {}
