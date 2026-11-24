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

  it('no subscription = Free, no add-on', () => {
    expect(effectiveBilling([], now, 3)).toEqual({
      planCode: 'free',
      planSubscriptionId: null,
      deliveryAddonUntil: null,
    });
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

  it('a lapsed plan drops to Free; the add-on is tracked on its own', () => {
    const eff = effectiveBilling(
      [
        sub({ currentPeriodEnd: at(-5), razorpaySubscriptionId: null }),
        sub({
          id: 'a',
          kind: 'delivery_addon',
          planCode: null,
          razorpaySubscriptionId: null,
          currentPeriodEnd: at(4),
        }),
      ],
      now,
      3,
    );
    expect(eff).toEqual({ planCode: 'free', planSubscriptionId: null, deliveryAddonUntil: at(4) });
  });

  it('GST invoice numbers are per Indian financial year, at most 16 characters', () => {
    expect(financialYear(new Date('2026-04-01T00:00:00+05:30'))).toBe('26-27');
    expect(financialYear(new Date('2026-03-31T23:59:00+05:30'))).toBe('25-26');
    expect(invoiceNumber('26-27', 123)).toBe('ADS/26-27/000123');
    expect(invoiceNumber('26-27', 123).length).toBeLessThanOrEqual(16);
  });
});
