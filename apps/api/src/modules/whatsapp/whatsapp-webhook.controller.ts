import { Controller, Get, HttpCode, Post, Query, type RawBodyRequest, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from '../auth/decorators';
import { WhatsappWebhookService } from './whatsapp-webhook.service';

/** Meta calls this (S-25): the GET handshake, then signed delivery updates. */
@ApiExcludeController()
@Controller('webhooks/whatsapp')
export class WhatsappWebhookController {
  constructor(private readonly webhook: WhatsappWebhookService) {}

  @Public()
  @Get()
  challenge(
    @Query('hub.mode') mode: string | undefined,
    @Query('hub.verify_token') token: string | undefined,
    @Query('hub.challenge') challenge: string | undefined,
  ): string {
    return this.webhook.challenge(mode, token, challenge);
  }

  @Public()
  @Post()
  @HttpCode(200)
  async receive(@Req() req: RawBodyRequest<Request>): Promise<{ ok: true }> {
    await this.webhook.handle(req.rawBody, req.get('x-hub-signature-256'));
    return { ok: true };
  }
}
