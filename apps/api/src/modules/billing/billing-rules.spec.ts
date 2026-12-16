import {
  effectiveBilling,
  financialYear,
  grantEnd,
  invoiceNumber,
  type SubscriptionFacts,
} from './billing-rules';

const DAY = 86_400_000;
const now = new Date('2026-11-24T10:00:00Z');
const at = (days: number) => new Date(now.getTime() + days * DAY);

const sub = (extra: Partial<SubscriptionFacts> = {}): SubscriptionFacts => ({
  id: 's1',
  kind: 'plan',
  planCode: 'basic',
  status: 'active',
  razorpaySubscriptionId: 'sub_1',
  currentPeriodEnd: at(10),
  graceUntil: null,
  cancelAtPeriodEnd: false,
  ...extra,
});

describe('billing rules (S-04)', () => {
  it('a renewing Razorpay subscription lasts to the paid month end plus the grace days', () => {
    expect(grantEnd(sub(), 3)).toEqual(at(13));
  });

  it('a past-due subscription keeps the plan until graceUntil', () => {
    expect(grantEnd(sub({ status: 'past_due', graceUntil: at(2) }), 3)).toEqual(at(2));
  });

  it('manual grants and subscriptions set to end get no grace', () => {
    expect(grantEnd(sub({ razorpaySubscriptionId: null }), 3)).toEqual(at(10));
    expect(grantEnd(sub({ cancelAtPeriodEnd: true }), 3)).toEqual(at(10));
    expect(grantEnd(sub({ status: 'cancelled' }), 3)).toEqual(at(10));
  });

  it('pending (unpaid checkout) and expired give nothing', () => {
    expect(grantEnd(sub({ status: 'pending' }), 3)).toBeNull();
    expect(grantEnd(sub({ status: 'expired' }), 3)).toBeNull();
  });

  it('no subscription = Free, no Delivery, no Appointments', () => {
    expect(effectiveBilling([], now, 3)).toEqual({
      planCode: 'free',
      planSubscriptionId: null,
      packageId: null,
      deliveryAddonUntil: null,
      appointmentsUntil: null,
      queuePacks: 0,
    });
  });

  it('a package gives its level, and Delivery and Appointments when it includes them', () => {
    const eff = effectiveBilling(
      [
        sub({
          id: 'x',
          packageId: 'pkg_basic_ad',
          includesAppointments: true,
          includesDelivery: true,
          razorpaySubscriptionId: null,
        }),
      ],
      now,
      3,
    );
    expect(eff).toEqual({
      planCode: 'basic',
      planSubscriptionId: 'x',
      packageId: 'pkg_basic_ad',
      deliveryAddonUntil: at(10),
      appointmentsUntil: at(10),
      queuePacks: 0,
    });
  });

  it('extra queue packs come from the row giving the package, and only with Appointments', () => {
    const appt = { packageId: 'pkg_ba', includesAppointments: true };
    // Same package: the row with more packs wins.
    expect(
      effectiveBilling(
        [sub({ id: 'a', ...appt, queuePacks: 1 }), sub({ id: 'b', ...appt, queuePacks: 3 })],
        now,
        3,
      ),
    ).toMatchObject({ planSubscriptionId: 'b', queuePacks: 3 });
    // Packs on a row without Appointments give nothing.
    expect(effectiveBilling([sub({ id: 'c', queuePacks: 2 })], now, 3).queuePacks).toBe(0);
  });

  it('a package without Appointments leaves the token system off', () => {
    const eff = effectiveBilling([sub({ planCode: 'premium', packageId: 'p' })], now, 3);
    expect(eff.appointmentsUntil).toBeNull();
    expect(eff.deliveryAddonUntil).toBeNull();
  });

  it('packages rank by level, then what they include', () => {
    const eff = effectiveBilling(
      [
        sub({ id: 'ba', packageId: 'ba', includesAppointments: true, currentPeriodEnd: at(30) }),
        sub({ id: 'bad', packageId: 'bad', includesAppointments: true, includesDelivery: true }),
      ],
      now,
      0,
    );
    expect(eff).toMatchObject({ planSubscriptionId: 'bad', packageId: 'bad' });
    // Appointments stays on to the later of the two paid periods.
    expect(eff.appointmentsUntil).toEqual(at(30));
    expect(eff.deliveryAddonUntil).toEqual(at(10));
  });

  it('the higher plan wins while two overlap (right after a switch)', () => {
    const eff = effectiveBilling(
      [
        sub({ id: 'b', planCode: 'basic', currentPeriodEnd: at(20) }),
        sub({ id: 'p', planCode: 'premium' }),
      ],
      now,
      0,
    );
    expect(eff).toMatchObject({ planCode: 'premium', planSubscriptionId: 'p' });
  });

  it('GST invoice numbers are per Indian financial year, at most 16 characters', () => {
    expect(financialYear(new Date('2026-04-01T00:00:00+05:30'))).toBe('26-27');
    expect(financialYear(new Date('2026-03-31T23:59:00+05:30'))).toBe('25-26');
    expect(invoiceNumber('26-27', 123)).toBe('ADS/26-27/000123');
    expect(invoiceNumber('26-27', 123).length).toBeLessThanOrEqual(16);
  });
});
