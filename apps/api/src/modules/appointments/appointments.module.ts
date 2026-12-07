import { Module } from '@nestjs/common';
import { NotifierModule } from '../notifications/notifier.module';
import { AppointmentAvailabilityCache } from './appointment-availability';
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
  ],
  providers: [
    AppointmentAvailabilityCache,
    AppointmentSettingsService,
    AppointmentsService,
    ShopAppointmentsService,
  ],
})
export class AppointmentsModule {}
