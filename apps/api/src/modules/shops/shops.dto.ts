import {
  addStaffSchema,
  ownerShopSchema,
  publishShopSchema,
  shopBasicsSchema,
  shopContactSchema,
  shopLocationSchema,
  shopOrdersSchema,
  shopPhotosSchema,
  shopStatusCardSchema,
  shopUploadSchema,
  staffListSchema,
  staffMemberSchema,
  uploadTicketSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';

// Request bodies
export class ShopBasicsDto extends createZodDto(shopBasicsSchema) {}
export class ShopLocationDto extends createZodDto(shopLocationSchema) {}
export class ShopPhotosDto extends createZodDto(shopPhotosSchema) {}
export class ShopContactDto extends createZodDto(shopContactSchema) {}
export class ShopOrdersDto extends createZodDto(shopOrdersSchema) {}
export class PublishShopDto extends createZodDto(publishShopSchema) {}
export class ShopUploadDto extends createZodDto(shopUploadSchema) {}
export class AddStaffDto extends createZodDto(addStaffSchema) {}

// Responses (OpenAPI only)
export class OwnerShopDto extends createZodDto(ownerShopSchema) {}
export class ShopStatusCardDto extends createZodDto(shopStatusCardSchema) {}
export class UploadTicketDto extends createZodDto(uploadTicketSchema) {}
export class StaffListDto extends createZodDto(staffListSchema) {}
export class StaffMemberDto extends createZodDto(staffMemberSchema) {}
