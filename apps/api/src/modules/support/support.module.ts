import { Module } from '@nestjs/common';
import { NotifierModule } from '../notifications/notifier.module';
import { AdminTicketsController, TicketsController } from './support.controller';
import { TicketsService } from './tickets.service';

/** Support tickets (S-16, A-14). */
@Module({
  imports: [NotifierModule],
  controllers: [TicketsController, AdminTicketsController],
  providers: [TicketsService],
})
export class SupportModule {}
