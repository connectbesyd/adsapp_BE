import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  type AdminSignupPage,
  adminSignupPageSchema,
  adminSignupQuerySchema,
  type CodeLanding,
  codeLandingSchema,
  coinHistoryQuerySchema,
  type CoinsHeld,
  coinsHeldSchema,
  type CoinsPage,
  coinsPageSchema,
  type CreatorCodeResult,
  creatorCodeInputSchema,
  creatorCodeResultSchema,
  type MyCreatorCode,
  myCreatorCodeSchema,
  type VoidSignupsResult,
  voidSignupsResultSchema,
  voidSignupsSchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { clientInfo } from '../../common/http/client-info';
import { CurrentUser, Public, type RequestUser, Roles } from '../auth/decorators';
import { CodeSignupsService } from './code-signups.service';
import { CoinsAdminService } from './coins-admin.service';

class CodeLandingDto extends createZodDto(codeLandingSchema) {}
class CreatorCodeInputDto extends createZodDto(creatorCodeInputSchema) {}
class CreatorCodeResultDto extends createZodDto(creatorCodeResultSchema) {}
class MyCreatorCodeDto extends createZodDto(myCreatorCodeSchema) {}
class CoinHistoryQueryDto extends createZodDto(coinHistoryQuerySchema) {}
class CoinsPageDto extends createZodDto(coinsPageSchema) {}
class SignupQueryDto extends createZodDto(adminSignupQuerySchema) {}
class SignupPageDto extends createZodDto(adminSignupPageSchema) {}
class VoidSignupsDto extends createZodDto(voidSignupsSchema) {}
class VoidSignupsResultDto extends createZodDto(voidSignupsResultSchema) {}
class CoinsHeldDto extends createZodDto(coinsHeldSchema) {}

const uuid = () => new ParseUUIDPipe();

/** The sign-up link adsapp.in/c/<code> (CR-07). */
@ApiTags('creators')
@Controller('c')
export class CodeLandingController {
  constructor(private readonly signups: CodeSignupsService) {}

  @Public()
  @Get(':code')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Is this creator code valid; the creator’s name and the coins it gives',
  })
  @ApiOkResponse({ type: CodeLandingDto })
  landing(@Param('code') code: string, @Req() req: Request): Promise<CodeLanding> {
    return this.signups.landing(code.slice(0, 40), clientInfo(req).ip);
  }
}

/** Entering a creator code and the coins wallet (CR-07 – CR-09). Customer accounts. */
@ApiTags('coins')
@ApiBearerAuth()
@Roles('user')
@Controller('me')
export class MyCoinsController {
  constructor(private readonly signups: CodeSignupsService) {}

  @Get('creator-code')
  @ApiOperation({
    summary: 'Can I still enter a code (until when), and a bonus waiting for a phone',
  })
  @ApiOkResponse({ type: MyCreatorCodeDto })
  mine(@CurrentUser() user: RequestUser): Promise<MyCreatorCode> {
    return this.signups.mine(user.id);
  }

  @Post('creator-code')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Use a creator code (new accounts only); coins now, or once a phone is verified',
  })
  @ApiOkResponse({ type: CreatorCodeResultDto })
  @ApiConflictResponse({ description: 'CODE_ALREADY_USED or CODE_WINDOW_CLOSED' })
  enter(
    @CurrentUser() user: RequestUser,
    @Body() body: CreatorCodeInputDto,
    @Req() req: Request,
  ): Promise<CreatorCodeResult> {
    return this.signups.enter(user.id, body.code, clientInfo(req).ip);
  }

  @Get('coins')
  @ApiOperation({ summary: 'Coins balance, its value, history and a waiting bonus' })
  @ApiOkResponse({ type: CoinsPageDto })
  coins(@CurrentUser() user: RequestUser, @Query() q: CoinHistoryQueryDto): Promise<CoinsPage> {
    return this.signups.coins(user.id, q);
  }
}

/** Code abuse controls (CR-17). Managers and above. */
@ApiTags('admin / creators')
@ApiBearerAuth()
@Roles('super_admin', 'admin', 'manager')
@Controller('admin')
export class AdminCoinsController {
  constructor(private readonly admin: CoinsAdminService) {}

  @Get('creator-codes/:id/signups')
  @ApiOperation({ summary: 'Sign-ups with a code: time, account, how it signed up, network' })
  @ApiOkResponse({ type: SignupPageDto })
  signups(@Param('id', uuid()) id: string, @Query() q: SignupQueryDto): Promise<AdminSignupPage> {
    return this.admin.signups(id, q);
  }

  @Post('creator-codes/:id/signups/void')
  @HttpCode(200)
  @ApiOperation({ summary: 'Void chosen sign-ups or a period: coins taken back, accounts told' })
  @ApiOkResponse({ type: VoidSignupsResultDto })
  voidSignups(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: VoidSignupsDto,
    @Req() req: Request,
  ): Promise<VoidSignupsResult> {
    return this.admin.voidSignups(actor.id, id, body, clientInfo(req).ip);
  }

  @Get('coins')
  @ApiOperation({ summary: 'Coins users hold and what they are worth' })
  @ApiOkResponse({ type: CoinsHeldDto })
  held(): Promise<CoinsHeld> {
    return this.admin.held();
  }
}
