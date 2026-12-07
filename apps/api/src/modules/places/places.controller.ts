import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type Category,
  categorySchema,
  type PlaceList,
  placeListSchema,
  placesQuerySchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';
import { BrowseRateLimitGuard } from '../../common/rate-limit/browse-rate-limit.guard';
import { Public } from '../auth/decorators';
import { PlacesService } from './places.service';

class CategoryDto extends createZodDto(categorySchema) {}
class PlacesQueryDto extends createZodDto(placesQuerySchema) {}
class PlaceListDto extends createZodDto(placeListSchema) {}

@ApiTags('places')
@Public()
@Controller()
export class PlacesController {
  constructor(private readonly places: PlacesService) {}

  @Get('categories')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Active shop categories, in display order' })
  @ApiOkResponse({ type: [CategoryDto] })
  categories(): Promise<Category[]> {
    return this.places.listCategories();
  }

  @Get('browse/places')
  @UseGuards(BrowseRateLimitGuard)
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({
    summary: 'Places to browse: pincodes with live shops, near a location or by name / pincode',
    description:
      'With lat/lng: places with at least `placeMinShops` live shops within 30 km, nearest first. With q: places whose locality or district matches, or whose pincode starts with q, any size. Open one by sending its lat/lng and radiusKm to the feeds. Rebuilt every hour.',
  })
  @ApiOkResponse({ type: PlaceListDto })
  async list(@Query() query: PlacesQueryDto): Promise<PlaceList> {
    return { items: await this.places.list(query) };
  }
}
