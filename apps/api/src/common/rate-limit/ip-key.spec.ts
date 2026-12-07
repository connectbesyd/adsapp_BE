import { ipKey } from './ip-key';

describe('ipKey (audit S3: per-IP limits count IPv6 per /64)', () => {
  it('keeps IPv4 as is and unwraps IPv4-mapped IPv6', () => {
    expect(ipKey('203.0.113.7')).toBe('203.0.113.7');
    expect(ipKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });

  it('puts every address of one /64 under one key', () => {
    const key = '2001:db8:1:2::/64';
    expect(ipKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(key);
    expect(ipKey('2001:0db8:0001:0002::9')).toBe(key);
    expect(ipKey('2001:db8:1:2::')).toBe(key);
    expect(ipKey('2001:db8:1:2::1%eth0')).toBe(key);
    expect(ipKey('2001:db8:1:3::1')).not.toBe(key); // the next /64 is someone else
  });

  it('handles short forms and leaves anything else unchanged', () => {
    expect(ipKey('::1')).toBe('0:0:0:0::/64');
    expect(ipKey('2001:db8::')).toBe('2001:db8:0:0::/64');
    expect(ipKey('not-an-ip')).toBe('not-an-ip');
  });
});
