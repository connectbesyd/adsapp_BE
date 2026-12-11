// What `demo:data` puts in a shop (a fancy store in Kakkanad, Kochi, by
// default): offer posts, coupon-only posts in all 5 designs, and events.
// Dates are relative to the run, so the data is always current.

import type { CouponDesign, DiscountType } from '@adsapp/shared';

export interface Palette {
  from: string;
  to: string;
  ink: string;
  accent: string;
}

export interface DemoPost {
  kind: 'offer' | 'coupon';
  title: string;
  discountType: DiscountType;
  /** percent: 1–100; flat: paise. */
  discountValue?: number;
  buyQty?: number;
  getQty?: number;
  terms?: string;
  /** Offer posts: how many generated photos (1–3). */
  photos?: number;
  /** Text on each photo, one list of lines per photo. */
  posterLines: string[][];
  palette: Palette;
  /** How many coupons; none = no coupon. */
  coupon?: number;
  couponDesign?: CouponDesign;
  /** Negative = already running. Default -1. */
  startsInDays?: number;
  endsInDays: number;
  /** How long ago it was published (feed freshness). */
  ageHours?: number;
}

export interface DemoEvent {
  title: string;
  description: string;
  placeName: string;
  /** Degrees from the shop's pin [lat, lng]; none = at the shop. */
  offset?: [number, number];
  inDays: number;
  /** Extra days for an event over several days. */
  days?: number;
  startHour: number;
  endHour: number;
  /** Posted by the first test customer instead of the owner (not tagged to the shop). */
  byCustomer?: boolean;
  posterLines: string[];
  palette: Palette;
}

const ROSE: Palette = { from: '#ffd1dc', to: '#ff7aa2', ink: '#5b0b2a', accent: '#ffffff' };
const GOLD: Palette = { from: '#fff3cf', to: '#e7b44c', ink: '#4a2c00', accent: '#7a1f1f' };
const TEAL: Palette = { from: '#c9f4ec', to: '#21a38a', ink: '#053b33', accent: '#ffffff' };
const NIGHT: Palette = { from: '#24325f', to: '#0e1430', ink: '#ffffff', accent: '#ffd36b' };
const BERRY: Palette = { from: '#efd9ff', to: '#8b3fd1', ink: '#2a0848', accent: '#ffffff' };

export const DEMO_POSTS: DemoPost[] = [
  {
    kind: 'offer',
    title: 'Wedding season: 25% off bridal bangle sets',
    discountType: 'percent',
    discountValue: 25,
    terms: 'On bridal bangle sets only. Not with other offers.',
    photos: 2,
    posterLines: [
      ['Bridal', 'bangle sets', '25% OFF'],
      ['Gold finish', '& stone work'],
    ],
    palette: GOLD,
    coupon: 50,
    couponDesign: 'gold',
    endsInDays: 20,
    ageHours: 3,
  },
  {
    kind: 'offer',
    title: 'Free gift box on purchases above ₹500',
    discountType: 'free_item',
    terms: 'One gift box per bill above ₹500.',
    photos: 1,
    posterLines: [['Free', 'gift box', 'above ₹500']],
    palette: ROSE,
    endsInDays: 15,
    ageHours: 30,
  },
  {
    kind: 'offer',
    title: 'Buy 2 get 1 free on hair accessories',
    discountType: 'buy_x_get_y',
    buyQty: 2,
    getQty: 1,
    photos: 3,
    posterLines: [
      ['Buy 2', 'get 1 free'],
      ['Clips &', 'scrunchies'],
      ['Hair bands', '& pins'],
    ],
    palette: BERRY,
    endsInDays: 10,
    ageHours: 50,
  },
  {
    kind: 'offer',
    title: '₹150 off on Christmas gift hampers above ₹999',
    discountType: 'flat',
    discountValue: 15_000,
    photos: 1,
    posterLines: [['Christmas', 'gift hampers', '₹150 OFF']],
    palette: NIGHT,
    startsInDays: 2,
    endsInDays: 18,
  },
  {
    kind: 'coupon',
    title: '₹100 off on bills above ₹999',
    discountType: 'flat',
    discountValue: 10_000,
    terms: 'Minimum bill ₹999. One per customer.',
    posterLines: [],
    palette: ROSE,
    coupon: 100,
    couponDesign: 'classic',
    endsInDays: 14,
    ageHours: 1,
  },
  {
    kind: 'coupon',
    title: 'Christmas special: 20% off on gift items',
    discountType: 'percent',
    discountValue: 20,
    posterLines: [],
    palette: ROSE,
    coupon: 50,
    couponDesign: 'festive',
    endsInDays: 16,
    ageHours: 6,
  },
  {
    kind: 'coupon',
    title: 'Buy 1 get 1 free on nail polish',
    discountType: 'buy_x_get_y',
    buyQty: 1,
    getQty: 1,
    posterLines: [],
    palette: ROSE,
    coupon: 30,
    couponDesign: 'paper',
    endsInDays: 7,
    ageHours: 20,
  },
  {
    kind: 'coupon',
    title: '₹300 off on bridal sets above ₹3,000',
    discountType: 'flat',
    discountValue: 30_000,
    terms: 'Bridal sets above ₹3,000.',
    posterLines: [],
    palette: GOLD,
    coupon: 20,
    couponDesign: 'gold',
    endsInDays: 25,
    ageHours: 12,
  },
  {
    kind: 'coupon',
    title: 'Flash deal: 40% off cosmetics this weekend',
    discountType: 'percent',
    discountValue: 40,
    posterLines: [],
    palette: NIGHT,
    coupon: 25,
    couponDesign: 'neon',
    endsInDays: 2,
    ageHours: 0.5,
  },
];

export const DEMO_EVENTS: DemoEvent[] = [
  {
    title: 'Bridal makeover & bangle styling workshop',
    description:
      'Learn how to match bangles, earrings and hair accessories with bridal wear. Free entry, limited seats. Tea and snacks served.',
    placeName: 'Ravi Fancy Store, Kakkanad',
    inDays: 4,
    startHour: 16,
    endHour: 19,
    posterLines: ['Bridal styling', 'workshop'],
    palette: GOLD,
  },
  {
    title: 'Kids craft Sunday: make your own bangles',
    description:
      'A fun morning for kids aged 6 to 12: paint and decorate your own bangles to take home. All materials provided.',
    placeName: 'Ravi Fancy Store, Kakkanad',
    inDays: 6,
    startHour: 10,
    endHour: 13,
    posterLines: ['Kids craft', 'Sunday'],
    palette: TEAL,
  },
  {
    title: 'Year-end mega sale weekend',
    description:
      'Two days of extra discounts on jewellery, cosmetics and gift items. Lucky draw for every bill above ₹1,000.',
    placeName: 'Ravi Fancy Store, Kakkanad',
    inDays: 16,
    days: 1,
    startHour: 10,
    endHour: 21,
    posterLines: ['Year-end', 'mega sale'],
    palette: BERRY,
  },
  {
    title: 'Kakkanad Christmas carol night',
    description:
      'Carols, a cake stall and a small Christmas market run by residents. Everyone is welcome; bring your family.',
    placeName: 'Community hall, Kakkanad',
    offset: [0.006, -0.004],
    inDays: 12,
    startHour: 18,
    endHour: 21,
    byCustomer: true,
    posterLines: ['Christmas', 'carol night'],
    palette: NIGHT,
  },
  {
    title: 'Weekend flea market near Infopark',
    description:
      'Handmade crafts, plants, books and street food from local sellers. Saturday and Sunday, 9 AM to 6 PM.',
    placeName: 'Near Infopark Phase 1, Kakkanad',
    offset: [-0.007, 0.018],
    inDays: 2,
    days: 1,
    startHour: 9,
    endHour: 18,
    byCustomer: true,
    posterLines: ['Weekend', 'flea market'],
    palette: ROSE,
  },
];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A 1080 × 1350 (4:5) poster: gradient, soft shapes, big lines of text and a footer. */
export function posterSvg(lines: string[], footer: string, p: Palette): string {
  // Bold text is about 0.62 em a character; keep the longest line inside ~920 px.
  const longest = Math.max(...lines.map((l) => l.length));
  const size = Math.min(lines.length > 2 ? 132 : 150, Math.floor(920 / (0.62 * longest)));
  const top = 675 - ((lines.length - 1) * size * 1.1) / 2;
  const text = lines
    .map(
      (l, i) =>
        `<text x="540" y="${Math.round(top + i * size * 1.1)}" font-size="${size}" font-weight="800" text-anchor="middle" fill="${p.ink}" font-family="DejaVu Sans, Arial, sans-serif">${esc(l)}</text>`,
    )
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.from}"/><stop offset="1" stop-color="${p.to}"/></linearGradient></defs>
  <rect width="1080" height="1350" fill="url(#g)"/>
  <circle cx="930" cy="180" r="260" fill="${p.accent}" opacity="0.18"/>
  <circle cx="120" cy="1180" r="320" fill="${p.accent}" opacity="0.14"/>
  <circle cx="160" cy="260" r="70" fill="none" stroke="${p.ink}" stroke-width="10" opacity="0.25"/>
  <circle cx="900" cy="1080" r="110" fill="none" stroke="${p.ink}" stroke-width="12" opacity="0.2"/>
  ${text}
  <rect x="300" y="1190" width="480" height="84" rx="42" fill="${p.ink}" opacity="0.9"/>
  <text x="540" y="1246" font-size="40" font-weight="700" text-anchor="middle" fill="${p.from}" font-family="DejaVu Sans, Arial, sans-serif">${esc(footer)}</text>
</svg>`;
}
