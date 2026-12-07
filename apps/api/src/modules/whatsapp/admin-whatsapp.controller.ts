import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  type AdminShopWhatsapp,
  type AdminWhatsappPack,
  whatsappPackCodeSchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { clientInfo } from '../../common/http/client-info';
import { ZodValidationPipe } from 'nestjs-zod';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import {
  AdjustWhatsappCreditsDto,
  AdminShopWhatsappDto,
  AdminWhatsappPackDto,
  AdminWhatsappPackListDto,
  CreateWhatsappPackDto,
  UpdateWhatsappPackDto,
} from './whatsapp.dto';
import { WhatsappAdminService } from './whatsapp-admin.service';

const ip = (req: Request) => clientInfo(req).ip;
const packCode = () => new ZodValidationPipe(whatsappPackCodeSchema);

/**
 * WhatsApp credits in the admin panel (S-25, A-09). Packs and prices,
 * adjustments: super admin. A shop's balance: everyone (support sees the
 * number masked).
 */
@ApiTags('admin / whatsapp')
@ApiBearerAuth()
@Controller('admin')
export class AdminWhatsappController {
  constructor(private readonly admin: WhatsappAdminService) {}

  @Roles('super_admin', 'admin')
  @Get('whatsapp/packs')
  @ApiOperation({ summary: 'Credit packs, on sale or not' })
  @ApiOkResponse({ type: AdminWhatsappPackListDto })
  async packs(): Promise<{ packs: AdminWhatsappPack[] }> {
    return { packs: await this.admin.packs() };
  }

  @Roles('super_admin')
  @Post('whatsapp/packs')
  @ApiOperation({ summary: 'Add a credit pack (super admin). Price 0 = not on sale' })
  @ApiCreatedResponse({ type: AdminWhatsappPackDto })
  @ApiConflictResponse({ description: 'WHATSAPP_PACK_EXISTS' })
  createPack(
    @CurrentUser() actor: RequestUser,
    @Body() body: CreateWhatsappPackDto,
    @Req() req: Request,
  ): Promise<AdminWhatsappPack> {
    return this.admin.createPack(actor.id, body, ip(req));
  }

  @Roles('super_admin')
  @Patch('whatsapp/packs/:code')
  @ApiOperation({
    summary: 'Change a credit pack (super admin)',
    description: 'Applies to new checkouts; credits already bought never change.',
  })
  @ApiOkResponse({ type: AdminWhatsappPackDto })
  updatePack(
    @CurrentUser() actor: RequestUser,
    @Param('code', packCode()) code: string,
    @Body() body: UpdateWhatsappPackDto,
    @Req() req: Request,
  ): Promise<AdminWhatsappPack> {
    return this.admin.updatePack(actor.id, code, body, ip(req));
  }

  @Roles('super_admin', 'admin', 'manager', 'support')
  @Get('shops/:id/whatsapp')
  @ApiOperation({ summary: "A shop's WhatsApp alerts, credits and the last 50 changes" })
  @ApiOkResponse({ type: AdminShopWhatsappDto })
  shop(
    @CurrentUser() actor: RequestUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AdminShopWhatsapp> {
    return this.admin.shop(id, actor.role);
  }

  @Roles('super_admin')
  @Post('shops/:id/whatsapp/adjust')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Add (+) or take (−) bought credits with a reason (super admin)',
  })
  @ApiOkResponse({ type: AdminShopWhatsappDto })
  adjust(
    @CurrentUser() actor: RequestUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: AdjustWhatsappCreditsDto,
    @Req() req: Request,
  ): Promise<AdminShopWhatsapp> {
    return this.admin.adjust(actor.id, id, body, ip(req));
  }
}
