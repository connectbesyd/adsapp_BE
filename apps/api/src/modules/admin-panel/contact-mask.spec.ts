import { maskLandline, shopContacts } from './contact-mask';

describe('shop contacts in the admin shop detail (rule 13)', () => {
  const shop = { whatsapp: '+919876543210', landline: '0484 2345678' };

  it('shows support masked numbers', () => {
    expect(shopContacts(shop, true)).toEqual({ whatsapp: '+91 98•••••210', landline: '04•••••678' });
  });

  it('shows managers and above the real numbers', () => {
    expect(shopContacts(shop, false)).toEqual(shop);
  });

  it('keeps missing numbers missing and hides short ones fully', () => {
    expect(shopContacts({ whatsapp: null, landline: null }, true)).toEqual({ whatsapp: null, landline: null });
    expect(maskLandline('12-34')).toBe('•••••');
  });
});
