import { imageSrcSet, profileOfImageKey } from '@adsapp/shared';
import { imageVariantKey, mediaFromBase } from '../../infra/storage/media-url';
import { incomingKey, isImageKey, originalKey, ownerKeyOf, parseIncomingKey } from './media-keys';

const ID = '0195a1b2-0000-7000-8000-0000000000aa';
const key = `shops/s1/logo/${ID}`;

describe('media keys', () => {
  it('reads back a holding key only under the expected prefix', () => {
    const incoming = incomingKey(key, 'jpg');
    expect(incoming).toBe(`private/incoming/${key}.jpg`);
    expect(parseIncomingKey(incoming, 'shops/s1/logo/')).toEqual({ key, ext: 'jpg' });
    expect(parseIncomingKey(incoming, 'shops/s1/photo/')).toBeNull();
    expect(parseIncomingKey(incoming, 'shops/s2/logo/')).toBeNull();
    expect(
      parseIncomingKey(`private/incoming/shops/s1/logo/../${ID}.jpg`, 'shops/s1/logo/'),
    ).toBeNull();
    expect(parseIncomingKey(`${key}.jpg`, 'shops/s1/logo/')).toBeNull();
  });

  it('accepts confirmed folders and older single files of the prefix only', () => {
    expect(isImageKey(key, 'shops/s1/logo/')).toBe(true);
    expect(isImageKey(`${key}.png`, 'shops/s1/logo/')).toBe(true);
    expect(isImageKey(`${key}.gif`, 'shops/s1/logo/')).toBe(false);
    expect(isImageKey(key, 'shops/s1/poster/')).toBe(false);
    expect(isImageKey(`private/incoming/${key}.jpg`, 'shops/s1/logo/')).toBe(false);
  });

  it('maps every stored file back to the key a row saves', () => {
    expect(ownerKeyOf(imageVariantKey(key, 'sm'))).toBe(key);
    expect(ownerKeyOf(originalKey(key, 'png'))).toBe(key);
    expect(ownerKeyOf(`${key}.jpg`)).toBe(`${key}.jpg`);
    expect(ownerKeyOf('shops/s1/notes.txt')).toBeNull();
  });

  it('gives every size of a new image, and the one file of an older one', () => {
    expect(mediaFromBase('https://cdn', key)).toEqual({
      key,
      url: `https://cdn/${key}/md.webp`,
      sizes: {
        sm: `https://cdn/${key}/sm.webp`,
        md: `https://cdn/${key}/md.webp`,
        lg: `https://cdn/${key}/lg.webp`,
      },
    });
    const old = `${key}.jpg`;
    const url = `https://cdn/${old}`;
    expect(mediaFromBase('https://cdn', old)).toEqual({
      key: old,
      url,
      sizes: { sm: url, md: url, lg: url },
    });
  });

  it('knows the size rules of each key, for srcset and re-processing', () => {
    expect(profileOfImageKey(`shops/s1/area_banner/${ID}`)).toBe('area_banner');
    expect(profileOfImageKey(`shops/s1/reel-requests/${ID}.jpg`)).toBe('reel_request');
    expect(profileOfImageKey(`events/u1/${ID}`)).toBe('event');
    expect(profileOfImageKey(`reports/u1/${ID}.png`)).toBe('report');
    expect(profileOfImageKey(`shops/s1/unknown/${ID}`)).toBeNull();
    expect(imageSrcSet(mediaFromBase('c', `shops/s1/area_banner/${ID}`))).toBe(
      `c/shops/s1/area_banner/${ID}/sm.webp 800w, c/shops/s1/area_banner/${ID}/md.webp 1600w, c/shops/s1/area_banner/${ID}/lg.webp 2400w`,
    );
    expect(imageSrcSet(mediaFromBase('c', `${key}.jpg`))).toBeUndefined();
  });
});
