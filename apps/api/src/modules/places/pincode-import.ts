import { inIndia } from '@adsapp/shared';

/**
 * India Post's "All India Pincode Directory" (data.gov.in, Government Open
 * Data License – India) has one row per post office: office name, pincode,
 * office type (H.O / S.O / B.O), district, state and, for many offices,
 * latitude and longitude. These helpers turn it into one row per pincode.
 */

export interface PincodeRow {
  pincode: string;
  name: string;
  district: string;
  state: string;
  lat: number | null;
  lng: number | null;
}

/** Column names as they appear in the published files (any case, spaces and underscores ignored). */
const COLUMNS = {
  office: ['officename', 'office'],
  pincode: ['pincode', 'pin'],
  type: ['officetype', 'type'],
  district: ['district', 'districtname'],
  state: ['statename', 'state'],
  lat: ['latitude', 'lat'],
  lng: ['longitude', 'long', 'lng'],
} as const;

export type ColumnIndex = Record<keyof typeof COLUMNS, number>;

const key = (h: string) => h.toLowerCase().replace(/[^a-z]/g, '');

/** Where each needed column is; throws naming the missing ones. Latitude and longitude may be missing. */
export function columnIndex(header: string[]): ColumnIndex {
  const keys = header.map(key);
  const index = {} as ColumnIndex;
  const missing: string[] = [];
  for (const [name, aliases] of Object.entries(COLUMNS) as [
    keyof typeof COLUMNS,
    readonly string[],
  ][]) {
    const at = keys.findIndex((k) => aliases.includes(k));
    index[name] = at;
    if (at < 0 && name !== 'lat' && name !== 'lng') missing.push(name);
  }
  if (missing.length > 0) {
    throw new Error(
      `The CSV has no column for: ${missing.join(', ')} (header: ${header.join(', ')})`,
    );
  }
  return index;
}

/** One CSV line (RFC 4180 quotes; the directory has no line breaks inside fields). */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(field);
      field = '';
    } else field += c;
  }
  out.push(field);
  return out.map((f) => f.trim());
}

const SMALL_WORDS = new Set(['and', 'of', 'the']);

/** "ERNAKULAM" → "Ernakulam", "JAMMU AND KASHMIR" → "Jammu and Kashmir"; mixed case is kept. */
export function tidyName(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean !== clean.toUpperCase()) return clean;
  return clean
    .toLowerCase()
    .split(' ')
    .map((w, i) => (i > 0 && SMALL_WORDS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

/** "Edappally S.O" → "Edappally"; "Thiruvananthapuram G.P.O." → "Thiruvananthapuram". */
export function officeLocality(office: string): string {
  return tidyName(office.replace(/\s+(?:[BSH]\.?\s?O|G\.?\s?P\.?\s?O|[BSH]O|GPO)\.?\s*$/i, ''));
}

/** Head offices name a pincode better than sub offices, and those better than branch (village) offices. */
function typeRank(type: string): number {
  const t = type.toUpperCase().replace(/[^A-Z]/g, '');
  if (t === 'HO' || t === 'GPO') return 0;
  if (t === 'SO' || t === 'PO') return 1;
  return 2;
}

function coordinate(text: string | undefined): number | null {
  if (!text) return null;
  const n = Number.parseFloat(text);
  return Number.isFinite(n) ? n : null;
}

interface Office {
  rank: number;
  name: string;
  district: string;
  state: string;
}

/**
 * Collects post-office rows into one row per pincode: named after its head or
 * sub office (else the first branch office alphabetically), with that
 * office's district and state, and the average position of its offices that
 * have coordinates inside India (null when none do). Rows with a malformed
 * pincode are skipped and counted.
 */
export class PincodeCollector {
  private readonly best = new Map<string, Office>();
  private readonly points = new Map<string, { lat: number; lng: number; n: number }>();
  skipped = 0;

  constructor(private readonly columns: ColumnIndex) {}

  add(fields: string[]): void {
    const c = this.columns;
    const pincode = (fields[c.pincode] ?? '').replace(/\s/g, '');
    const office = fields[c.office] ?? '';
    const district = fields[c.district] ?? '';
    const state = fields[c.state] ?? '';
    if (!/^[1-9]\d{5}$/.test(pincode) || !office || !district || !state) {
      this.skipped++;
      return;
    }
    const candidate: Office = {
      rank: typeRank(fields[c.type] ?? ''),
      name: officeLocality(office),
      district: tidyName(district),
      state: tidyName(state),
    };
    const current = this.best.get(pincode);
    if (
      !current ||
      candidate.rank < current.rank ||
      (candidate.rank === current.rank && candidate.name < current.name)
    ) {
      this.best.set(pincode, candidate);
    }
    const lat = c.lat >= 0 ? coordinate(fields[c.lat]) : null;
    const lng = c.lng >= 0 ? coordinate(fields[c.lng]) : null;
    if (lat !== null && lng !== null && inIndia({ lat, lng })) {
      const p = this.points.get(pincode) ?? { lat: 0, lng: 0, n: 0 };
      this.points.set(pincode, { lat: p.lat + lat, lng: p.lng + lng, n: p.n + 1 });
    }
  }

  rows(): PincodeRow[] {
    return [...this.best.entries()]
      .map(([pincode, o]) => {
        const p = this.points.get(pincode);
        return {
          pincode,
          name: o.name,
          district: o.district,
          state: o.state,
          lat: p ? p.lat / p.n : null,
          lng: p ? p.lng / p.n : null,
        };
      })
      .sort((a, b) => a.pincode.localeCompare(b.pincode));
  }
}
