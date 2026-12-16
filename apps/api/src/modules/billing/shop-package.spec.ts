import { queuePacksAllowed } from '@adsapp/shared';
import { toShopPackage } from './shop-package';

describe('extra appointment queues (decided 14 Dec 2026)', () => {
  const row = (over: Record<string, unknown> = {}) =>
    ({
      code: 'basic_appointments',
      name: 'Basic + Appointments',
      includesAppointments: true,
      includesDelivery: false,
      maxOffers: 15,
      maxCoupons: 10,
      maxBanners: 0,
      maxStaff: 1,
      maxShopVideos: 3,
      maxAppointmentQueues: 5,
      priorityRanking: false,
      notifyFollowers: true,
      allInsights: false,
      whatsappCreditsMonthly: 0,
      maxItems: 0,
      maxOrdersMonthly: 0,
      premiumBadge: false,
      plan: { code: 'basic' as const },
      ...over,
    }) as Parameters<typeof toShopPackage>[0];

  it('each pack adds 5 queues to the package, never past 20', () => {
    expect(toShopPackage(row()).maxAppointmentQueues).toBe(5);
    expect(toShopPackage(row(), 2).maxAppointmentQueues).toBe(15);
    expect(toShopPackage(row(), 3).maxAppointmentQueues).toBe(20);
    expect(toShopPackage(row({ maxAppointmentQueues: 20 }), 3).maxAppointmentQueues).toBe(20);
  });

  it('packs give nothing to a package without Appointments', () => {
    const p = row({ includesAppointments: false, maxAppointmentQueues: 0 });
    expect(toShopPackage(p, 2).maxAppointmentQueues).toBe(0);
  });

  it('how many packs a package can take: up to 3, within the 20-queue cap', () => {
    expect(queuePacksAllowed({ includesAppointments: true, maxAppointmentQueues: 5 })).toBe(3);
    expect(queuePacksAllowed({ includesAppointments: true, maxAppointmentQueues: 12 })).toBe(1);
    expect(queuePacksAllowed({ includesAppointments: true, maxAppointmentQueues: 20 })).toBe(0);
    expect(queuePacksAllowed({ includesAppointments: false, maxAppointmentQueues: 0 })).toBe(0);
  });
});
