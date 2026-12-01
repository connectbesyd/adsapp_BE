import { Controller, Delete, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { type LikeState, likeStateSchema } from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { LikesService } from './likes.service';

class LikeStateDto extends createZodDto(likeStateSchema) {}

const uuid = () => new ParseUUIDPipe();

/**
 * Like and unlike posts (U-29). Customer accounts only (end users and shop
 * owners; never staff or admins). Both calls are idempotent and answer the
 * post's like state, so the heart and the count can be redrawn from it.
 */
@ApiTags('likes')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller()
export class LikesController {
  constructor(private readonly likes: LikesService) {}

  @Put('offers/:id/like')
  @ApiOperation({ summary: 'Like an offer (no-op if already liked)' })
  @ApiOkResponse({ type: LikeStateDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: the offer is not live' })
  @ApiForbiddenResponse({ description: "FORBIDDEN: your own shop's offer" })
  likeOffer(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) offerId: string,
  ): Promise<LikeState> {
    return this.likes.likeOffer(user.id, offerId);
  }

  @Delete('offers/:id/like')
  @ApiOperation({ summary: 'Take back a like (no-op if not liked)' })
  @ApiOkResponse({ type: LikeStateDto })
  unlikeOffer(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) offerId: string,
  ): Promise<LikeState> {
    return this.likes.unlikeOffer(user.id, offerId);
  }

  @Put('events/:id/like')
  @ApiOperation({ summary: 'Like an event (no-op if already liked)' })
  @ApiOkResponse({ type: LikeStateDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: the event is not live or has ended' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN: your own event' })
  likeEvent(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) eventId: string,
  ): Promise<LikeState> {
    return this.likes.likeEvent(user.id, eventId);
  }

  @Delete('events/:id/like')
  @ApiOperation({ summary: 'Take back a like on an event (no-op if not liked)' })
  @ApiOkResponse({ type: LikeStateDto })
  unlikeEvent(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) eventId: string,
  ): Promise<LikeState> {
    return this.likes.unlikeEvent(user.id, eventId);
  }
}
