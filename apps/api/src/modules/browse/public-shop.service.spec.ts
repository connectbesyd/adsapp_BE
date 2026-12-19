import { isShopId, shopQrPath } from '@adsapp/shared';
import { makeSlug } from '../shops/shop-profile.service';
import { liveShopWhere } from './public-shop.service';

describe('shop QR code: a live shop by slug or id', () => {
  const id = '019b2a7e-4c1d-7f3a-9b2e-5d6c7a8b9c0d';

  it('finds a live shop by its id', () => {
    expect(liveShopWhere(id)).toEqual({ id, status: 'live' });
  });

  it('finds a live shop by its slug', () => {
    expect(liveShopWhere('city-bakery-x7k2')).toEqual({ slug: 'city-bakery-x7k2', status: 'live' });
  });

  it('never takes a slug for an id, whatever the shop is called', () => {
    for (const name of [
      id,
      '019b2a7e 4c1d 7f3a 9b2e 5d6c7a8b9c0d',
      'abcdef01-2345-6789-abcd-ef0123456789',
      '',
      'Café ☕',
    ]) {
      expect(isShopId(makeSlug(name))).toBe(false);
    }
  });

  it('only accepts a whole UUID as an id', () => {
    expect(isShopId(id)).toBe(true);
    expect(isShopId(`${id}x`)).toBe(false);
    expect(isShopId('not-an-id')).toBe(false);
  });

  it('the QR code opens /s/<shop id>', () => {
    expect(shopQrPath(id)).toBe(`/s/${id}`);
  });
});
