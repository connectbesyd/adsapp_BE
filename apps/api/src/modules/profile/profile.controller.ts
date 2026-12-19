import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  FollowingList,
  FollowState,
  OtpSent,
  Profile,
  SavedLocation,
  SavedLocationList,
} from '@adsapp/shared';
import type { Request } from 'express';
import { ZodValidationPipe } from 'nestjs-zod';
import { clientInfo } from '../../common/http/client-info';
import { OtpSentDto } from '../auth/auth.dto';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { FollowsService } from './follows.service';
import { LocationsService } from './locations.service';
import {
  type ContactSendBody,
  ContactSendDto,
  type ContactVerifyBody,
  ContactVerifyDto,
  DeleteAccountDto,
  DeleteAccountSendDto,
  FollowingListDto,
  FollowStateDto,
  MuteFollowDto,
  ProfileDto,
  SavedLocationDto,
  SavedLocationInputDto,
  SavedLocationListDto,
  UpdateProfileDto,
} from './profile.dto';
import { ProfileService } from './profile.service';

const uuid = () => new ParseUUIDPipe();

/** The logged-in user's profile (U-18, U-20). */
@ApiTags('profile')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller('me')
export class ProfileController {
  constructor(
    private readonly profile: ProfileService,
    private readonly locations: LocationsService,
    private readonly follows: FollowsService,
  ) {}

  @Get('profile')
  @ApiOperation({ summary: 'Name, phone, email, notification setting' })
  @ApiOkResponse({ type: ProfileDto })
  get(@CurrentUser() user: RequestUser): Promise<Profile> {
    return this.profile.get(user.id);
  }

  @Patch('profile')
  @ApiOperation({ summary: 'Change the name or the offer notifications setting' })
  @ApiOkResponse({ type: ProfileDto })
  update(@CurrentUser() user: RequestUser, @Body() body: UpdateProfileDto): Promise<Profile> {
    return this.profile.update(user.id, body);
  }

  @Post('contact/otp')
  @HttpCode(200)
  @ApiOperation({ summary: 'Add or change phone/email, step 1: send a code to the new one' })
  @ApiBody({ type: ContactSendDto })
  @ApiOkResponse({ type: OtpSentDto })
  @ApiConflictResponse({ description: 'PHONE_IN_USE or EMAIL_IN_USE' })
  async sendContactCode(
    @CurrentUser() user: RequestUser,
    @Body(new ZodValidationPipe(ContactSendDto)) body: ContactSendBody,
    @Req() req: Request,
  ): Promise<OtpSent> {
    return this.profile.sendContactCode(user.id, body, clientInfo(req).ip);
  }

  @Post('contact/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Step 2: verify the code; the new phone/email replaces the old one' })
  @ApiBody({ type: ContactVerifyDto })
  @ApiOkResponse({ type: ProfileDto })
  verifyContact(
    @CurrentUser() user: RequestUser,
    @Body(new ZodValidationPipe(ContactVerifyDto)) body: ContactVerifyBody,
  ): Promise<Profile> {
    const contact =
      body.channel === 'whatsapp'
        ? { channel: body.channel, phone: body.phone }
        : { channel: body.channel, email: body.email };
    return this.profile.verifyContact(user.id, contact, body.code);
  }

  @Get('locations')
  @ApiOperation({ summary: 'Saved locations, default first' })
  @ApiOkResponse({ type: SavedLocationListDto })
  async listLocations(@CurrentUser() user: RequestUser): Promise<SavedLocationList> {
    return { locations: await this.locations.list(user.id) };
  }

  @Post('locations')
  @ApiOperation({ summary: 'Save a location (max 10). The first one is the default' })
  @ApiCreatedResponse({ type: SavedLocationDto })
  addLocation(
    @CurrentUser() user: RequestUser,
    @Body() body: SavedLocationInputDto,
  ): Promise<SavedLocation> {
    return this.locations.create(user.id, body);
  }

  @Put('locations/:id')
  @ApiOperation({ summary: 'Edit a saved location (isDefault: true makes it the default)' })
  @ApiOkResponse({ type: SavedLocationDto })
  replaceLocation(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: SavedLocationInputDto,
  ): Promise<SavedLocation> {
    return this.locations.replace(user.id, id, body);
  }

  @Delete('locations/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a saved location' })
  @ApiNoContentResponse()
  removeLocation(@CurrentUser() user: RequestUser, @Param('id', uuid()) id: string): Promise<void> {
    return this.locations.remove(user.id, id);
  }

  @Get('following')
  @ApiOperation({ summary: 'Followed shops (U-12)' })
  @ApiOkResponse({ type: FollowingListDto })
  following(@CurrentUser() user: RequestUser): Promise<FollowingList> {
    return this.follows.list(user.id);
  }

  @Post('delete/otp')
  @HttpCode(200)
  @ApiOperation({ summary: 'Delete account, step 1: a code to your own phone or email' })
  @ApiOkResponse({ type: OtpSentDto })
  @ApiConflictResponse({ description: 'ACCOUNT_DELETE_BLOCKED (owns a shop)' })
  async sendDeleteCode(
    @CurrentUser() user: RequestUser,
    @Body() body: DeleteAccountSendDto,
    @Req() req: Request,
  ): Promise<OtpSent> {
    return this.profile.sendDeleteCode(user.id, body.channel, body.confirm, clientInfo(req).ip);
  }

  @Post('delete')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Delete account, step 2: removes personal data and logs out everywhere (U-20)',
  })
  @ApiNoContentResponse()
  deleteAccount(@CurrentUser() user: RequestUser, @Body() body: DeleteAccountDto): Promise<void> {
    return this.profile.deleteAccount(user.id, body.channel, body.code, body.confirm);
  }
}

/** Follow, unfollow and mute a shop (U-12). */
@ApiTags('profile')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller('shops/:shopId/follow')
export class FollowsController {
  constructor(private readonly follows: FollowsService) {}

  @Post()
  @HttpCode(200)
  @ApiOperation({ summary: 'Follow (no-op if already following)' })
  @ApiOkResponse({ type: FollowStateDto })
  follow(
    @CurrentUser() user: RequestUser,
    @Param('shopId', uuid()) shopId: string,
  ): Promise<FollowState> {
    return this.follows.follow(user.id, shopId);
  }

  @Delete()
  @ApiOperation({ summary: 'Unfollow (no-op if not following)' })
  @ApiOkResponse({ type: FollowStateDto })
  unfollow(
    @CurrentUser() user: RequestUser,
    @Param('shopId', uuid()) shopId: string,
  ): Promise<FollowState> {
    return this.follows.unfollow(user.id, shopId);
  }

  @Patch()
  @ApiOperation({ summary: "Mute or unmute this shop's offer notifications" })
  @ApiOkResponse({ type: FollowStateDto })
  mute(
    @CurrentUser() user: RequestUser,
    @Param('shopId', uuid()) shopId: string,
    @Body() body: MuteFollowDto,
  ): Promise<FollowState> {
    return this.follows.mute(user.id, shopId, body.muted);
  }
}
