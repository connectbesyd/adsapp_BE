import {
  catalogListQuerySchema,
  catalogUploadSchema,
  couponInputSchema,
  importItemsSchema,
  itemInputSchema,
  itemListSchema,
  itemSchema,
  offerInputSchema,
  ownerOfferListSchema,
  ownerOfferSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

// Request bodies
export class ItemInputDto extends createZodDto(itemInputSchema) {}
export class ImportItemsDto extends createZodDto(importItemsSchema) {}
export class OfferInputDto extends createZodDto(offerInputSchema) {}
export class CouponInputDto extends createZodDto(couponInputSchema) {}
export class CatalogUploadDto extends createZodDto(catalogUploadSchema) {}
export class CatalogListQueryDto extends createZodDto(catalogListQuerySchema) {}

// Responses (OpenAPI only)
export class ItemDto extends createZodDto(itemSchema) {}
export class ItemListDto extends createZodDto(itemListSchema) {}
export class ImportResultDto extends createZodDto(z.object({ created: z.number().int() })) {}
export class OwnerOfferDto extends createZodDto(ownerOfferSchema) {}
export class OwnerOfferListDto extends createZodDto(ownerOfferListSchema) {}
