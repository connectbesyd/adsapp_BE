import { Global, Module } from '@nestjs/common';
import { RateLimitService } from './rate-limit/rate-limit.service';
import { SettingsService } from './settings/settings.service';

/** Cross-cutting services available to every module. */
@Global()
@Module({
  providers: [RateLimitService, SettingsService],
  exports: [RateLimitService, SettingsService],
})
export class CommonModule {}
