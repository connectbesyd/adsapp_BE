import { Module } from '@nestjs/common';
import { ShopGoLiveService } from './shop-go-live.service';
import { ShopJobsProcessor } from './shop-jobs.processor';

/** Shop job processors; imported only by WorkerModule. */
@Module({
  providers: [ShopGoLiveService, ShopJobsProcessor],
})
export class ShopsWorkerModule {}
