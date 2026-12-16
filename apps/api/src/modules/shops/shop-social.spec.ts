import { normalizeSocialLink, shopSocialSchema } from '@adsapp/shared';

describe('shop social links', () => {
  it.each([
    ['instagram', 'instagram.com/ravistores', 'https://instagram.com/ravistores'],
    ['instagram', 'https://www.instagram.com/ravi/?hl=en', 'https://www.instagram.com/ravi/?hl=en'],
    ['facebook', 'm.facebook.com/profile.php?id=1', 'https://m.facebook.com/profile.php?id=1'],
    ['facebook', 'fb.com/ravi', 'https://fb.com/ravi'],
    ['youtube', 'http://youtube.com/@ravi', 'https://youtube.com/@ravi'],
    ['youtube', 'youtu.be/abc', 'https://youtu.be/abc'],
    ['linkedin', 'in.linkedin.com/company/ravi', 'https://in.linkedin.com/company/ravi'],
  ] as const)('keeps a %s link: %s', (platform, raw, url) => {
    expect(normalizeSocialLink(platform, raw)).toBe(url);
  });

  it.each([
    ['instagram', 'https://evil.com/instagram.com/x'],
    ['instagram', 'https://instagram.com.evil.com/x'],
    ['instagram', 'https://user@instagram.com/x'],
    ['instagram', 'instagram.com:8080/x'],
    ['instagram', 'instagram.com'],
    ['instagram', 'instagram.com/'],
    ['instagram', 'facebook.com/ravi'],
    ['linkedin', 'javascript:alert(1)'],
    ['youtube', 'youtube.com/<script>'],
  ] as const)('refuses a %s link: %s', (platform, raw) => {
    expect(normalizeSocialLink(platform, raw)).toBeNull();
  });

  it('clears empty and missing links, and refuses a wrong one with a message', () => {
    expect(shopSocialSchema.parse({ instagram: '  ', facebook: null })).toEqual({
      instagram: null,
      facebook: null,
      youtube: null,
      linkedin: null,
    });
    const bad = shopSocialSchema.safeParse({ youtube: 'instagram.com/ravi' });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]).toMatchObject({ path: ['youtube'], message: 'Paste your YouTube page link' });
  });

  it('refuses a link longer than 200 characters', () => {
    expect(shopSocialSchema.safeParse({ instagram: `instagram.com/${'a'.repeat(200)}` }).success).toBe(false);
  });
});
