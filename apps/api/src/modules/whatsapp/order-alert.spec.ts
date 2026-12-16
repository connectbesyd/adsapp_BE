import { WHATSAPP } from '@adsapp/shared';
import { param } from '../../infra/whatsapp/whatsapp.client';
import { type AlertOrder, itemsText, orderAlertBody } from './order-alert';

const order = (extra: Partial<AlertOrder> = {}): AlertOrder => ({
  number: 10234n,
  total: 64000,
  deliveryFee: 3000,
  note: 'Call before\ncoming',
  addressSnapshot: {
    label: 'Home',
    line: '12/4 MG Road',
    landmark: 'Bus stop',
    area: 'Kakkanad',
    pincode: '682030',
    lat: 10,
    lng: 76,
    customerName: 'Anu',
    customerPhone: '+919876543210',
  },
  shop: { name: 'Rani Boutique' },
  items: [
    { name: 'Kurti (M)', quantity: 2, lineTotal: 50000 },
    { name: 'Dupatta', quantity: 1, lineTotal: 14000 },
  ],
  ...extra,
});

describe('order alert text (S-25)', () => {
  it('fills the 8 template variables from the order', () => {
    expect(orderAlertBody(order())).toEqual([
      '10234',
      'Rani Boutique',
      'Anu',
      '+919876543210',
      '12/4 MG Road, near Bus stop, Kakkanad, 682030',
      'Kurti (M) ×2 ₹500, Dupatta ×1 ₹140',
      '₹640 incl. ₹30 delivery',
      // WhatsApp refuses new lines inside a variable.
      'Call before coming',
    ]);
  });

  it('never sends an empty variable', () => {
    const body = orderAlertBody(order({ note: null, deliveryFee: 0, addressSnapshot: null }));
    expect(body[2]).toBe('Customer');
    expect(body[3]).toBe('-');
    expect(body[4]).toBe('-');
    expect(body[6]).toBe('₹640');
    expect(body[7]).toBe('-');
  });

  it('cuts a long item list and says how many more', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({
      name: `Basmati rice premium pack ${i + 1}`,
      quantity: 1,
      lineTotal: 10000,
    }));
    const text = itemsText(items);
    expect(text.length).toBeLessThanOrEqual(WHATSAPP.MAX_ITEMS_TEXT);
    expect(text).toMatch(/… and \d+ more$/);
    const shown = text.split(', ').length;
    expect(text).toContain(`and ${40 - shown} more`);
  });

  it('names the size ordered after the item (14 Dec 2026)', () => {
    expect(
      itemsText([
        { name: 'Tea powder', variantLabel: '2 kg', quantity: 2, lineTotal: 90000 },
        { name: 'Dal', variantLabel: null, quantity: 1, lineTotal: 14000 },
      ]),
    ).toBe('Tea powder 2 kg ×2 ₹900, Dal ×1 ₹140');
  });

  it('cuts one very long item name too', () => {
    const text = itemsText([
      { name: 'x'.repeat(1000), quantity: 1, lineTotal: 100 },
      { name: 'Dal', quantity: 1, lineTotal: 100 },
    ]);
    expect(text.length).toBeLessThanOrEqual(WHATSAPP.MAX_ITEMS_TEXT);
    expect(text).toMatch(/… and 1 more$/);
  });

  it('param() strips tabs, new lines and long space runs', () => {
    expect(param('a\t\tb\r\nc     d')).toBe('a b c d');
    expect(param('   ')).toBe('-');
  });
});
