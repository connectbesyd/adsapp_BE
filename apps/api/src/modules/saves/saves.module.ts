import { Module } from '@nestjs/common';
import { SavesController } from './saves.controller';
import { SavesService } from './saves.service';

/** Saved offers and shops (U-39). */
@Module({
  controllers: [SavesController],
  providers: [SavesService],
})
export class SavesModule {}
