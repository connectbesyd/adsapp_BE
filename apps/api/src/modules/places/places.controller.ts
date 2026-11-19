import { Controller, Get, Header } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type Category, categorySchema } from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';
import { Public } from '../auth/decorators';
import { PlacesService } from './places.service';

class CategoryDto extends createZodDto(categorySchema) {}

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
}
