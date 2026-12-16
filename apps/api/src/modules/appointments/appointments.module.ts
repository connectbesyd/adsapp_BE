import { Module } from '@nestjs/common';
import { NotifierModule } from '../notifications/notifier.module';
import { AppointmentAvailabilityCache } from './appointment-availability';
import { AppointmentQueuesController } from './appointment-queues.controller';
import { AppointmentQueuesService } from './appointment-queues.service';
import { AppointmentSettingsService } from './appointment-settings.service';
import {
  AppointmentAvailabilityController,
  AppointmentsController,
  ShopAppointmentsController,
} from './appointments.controller';
import { AppointmentsService } from './appointments.service';
import { ShopAppointmentsService } from './shop-appointments.service';

/** Appointments: the token system of packages with Appointments (U-35 – U-37, S-21 – S-23). */
@Module({
  imports: [NotifierModule],
  controllers: [
    AppointmentAvailabilityController,
    AppointmentsController,
    ShopAppointmentsController,
    AppointmentQueuesController,
  ],
  providers: [
    AppointmentAvailabilityCache,
    AppointmentQueuesService,
    AppointmentSettingsService,
    AppointmentsService,
    ShopAppointmentsService,
  ],
})
export class AppointmentsModule {}
