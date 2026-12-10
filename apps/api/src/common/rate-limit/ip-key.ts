import { isIPv4, isIPv6 } from 'node:net';

/**
 * The part of a client address that per-IP limits count (audit S3, P1/N3).
 * One IPv6 connection gets a whole /64 (2^64 addresses), so IPv6 is counted
 * per /64; IPv4-mapped IPv6 (`::ffff:1.2.3.4`) counts as the IPv4 address.
 * Anything unparseable is returned unchanged.
 */
export function ipKey(ip: string): string {
  const bare = ip.split('%')[0]!; // drop an IPv6 zone id (fe80::1%eth0)
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(bare);
  if (mapped && isIPv4(mapped[1]!)) return mapped[1]!;
  if (!isIPv6(bare)) return ip;
  return `${expandIpv6(bare).slice(0, 4).join(':')}::/64`;
}

/**
 * The IPv6 /48 an address (or its `ipKey`) belongs to, or null for IPv4 and
 * anything unparseable (audit SEC-2). A free IPv6 tunnel hands out a whole
 * /48 = 65,536 /64s, so counting only per /64 lets one person get 65,536
 * allowances; sensitive limits also count the /48. IPv4 has no such level:
 * a /24 of carrier-NAT addresses holds far more real users than attackers.
 */
export function ipNetworkKey(ip: string): string | null {
  const key = ipKey(ip);
  if (!key.endsWith('::/64')) return null;
  return `${key.split(':').slice(0, 3).join(':')}::/48`;
}

/** The 8 hextets of an IPv6 address, without leading zeros. */
function expandIpv6(ip: string): string[] {
  const groups = (part: string): string[] => {
    if (!part) return [];
    const parts = part.split(':');
    // A trailing dotted IPv4 (e.g. 64:ff9b::1.2.3.4) fills two hextets.
    if (parts.at(-1)!.includes('.')) parts.splice(-1, 1, '0', '0');
    return parts;
  };
  const [head = '', tail] = ip.split('::');
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const zeros = Array<string>(Math.max(8 - left.length - right.length, 0)).fill('0');
  return [...left, ...zeros, ...right].map((h) => parseInt(h, 16).toString(16));
}
