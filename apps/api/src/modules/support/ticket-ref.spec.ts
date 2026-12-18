import { ticketRef } from '@adsapp/shared';

describe('ticketRef (S-16, A-14)', () => {
  it('shows the running number as TKT- and 6 digits', () => {
    expect(ticketRef(12)).toBe('TKT-000012');
    expect(ticketRef(1)).toBe('TKT-000001');
    expect(ticketRef(123456n)).toBe('TKT-123456');
  });

  it('keeps every digit once past 999,999', () => {
    expect(ticketRef(1_234_567)).toBe('TKT-1234567');
  });
});
