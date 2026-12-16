import {
  bannerListSchema,
  bannerQuerySchema,
  browseQuerySchema,
  eventFeedPageSchema,
  eventFeedQuerySchema,
  eventPageSchema,
  feedPageSchema,
  feedQuerySchema,
  offerPageSchema,
  publicItemPageQuerySchema,
  publicItemPageSchema,
  publicShopSchema,
  shopPageSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';

// Query strings
export class FeedQueryDto extends createZodDto(feedQuerySchema) {}
export class BrowseQueryDto extends createZodDto(browseQuerySchema) {}
export class BannerQueryDto extends createZodDto(bannerQuerySchema) {}
export class EventFeedQueryDto extends createZodDto(eventFeedQuerySchema) {}

// Responses (OpenAPI only)
export class FeedPageDto extends createZodDto(feedPageSchema) {}
export class ShopPageDto extends createZodDto(shopPageSchema) {}
export class BannerListDto extends createZodDto(bannerListSchema) {}
export class PublicShopDto extends createZodDto(publicShopSchema) {}
export class OfferPageDto extends createZodDto(offerPageSchema) {}
export class EventFeedPageDto extends createZodDto(eventFeedPageSchema) {}
export class EventPageDto extends createZodDto(eventPageSchema) {}
export class PublicItemPageQueryDto extends createZodDto(publicItemPageQuerySchema) {}
export class PublicItemPageDto extends createZodDto(publicItemPageSchema) {}
