import {
  codeDayLetter,
  codeNamePart,
  formatCreatorCode,
  normaliseCreatorCode,
  youtubeHandle,
  youtubeVideoId,
} from '@adsapp/shared';
import { capPerCreator, orderVideos } from '../videos/videos-browse.service';
import type { VideoRow } from '../videos/video-queries';
import { assertOwnChannel } from '../videos/videos.service';
import { freeNumber } from './creator-codes';

describe('YouTube links (U-25)', () => {
  it.each([
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['youtube.com/shorts/dQw4w9WgXcQ?feature=share', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=3s', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/watch?feature=x&v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?si=abc', 'dQw4w9WgXcQ'],
  ])('takes the id from %s', (link, id) => {
    expect(youtubeVideoId(link)).toBe(id);
  });

  it.each([
    'https://vimeo.com/123',
    'https://www.youtube.com/playlist?list=PL123',
    'https://www.youtube.com/shorts/short',
    'https://evil.com/youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com.evil.com/shorts/dQw4w9WgXcQ',
  ])('refuses %s', (link) => {
    expect(youtubeVideoId(link)).toBeNull();
  });

  it('reads the channel @handle, lower case', () => {
    expect(youtubeHandle('https://www.youtube.com/@RickAstleyYT')).toBe('@rickastleyyt');
    expect(youtubeHandle('youtube.com/@adhi.vlogs/shorts')).toBe('@adhi.vlogs');
    expect(youtubeHandle('https://www.youtube.com/channel/UC123')).toBeNull();
  });

  it('a creator reel must come from the approved channel (CR-05)', () => {
    expect(() => assertOwnChannel('@adhi', '@adhi')).not.toThrow();
    expect(() => assertOwnChannel('@someone', '@adhi')).toThrow('your own channel');
    expect(() => assertOwnChannel(null, '@adhi')).toThrow();
  });
});

describe('creator codes (CR-06)', () => {
  it('name part: first word, A–Z, upper case, at most 8; else the channel handle', () => {
    expect(codeNamePart('Adhi Krishnan', '@x')).toBe('ADHI');
    expect(codeNamePart('Sreelakshmiamma R', '@x')).toBe('SREELAKS');
    expect(codeNamePart('Jo', '@kochifoodie')).toBe('KOCHIFOO');
    expect(codeNamePart(null, '@ab1')).toBe('ABX');
  });

  it('day letter: the weekday of the approval in India time', () => {
    // 22:00 UTC on Tuesday 1 Dec 2026 is 03:30 on Wednesday in India.
    expect(codeDayLetter(new Date('2026-12-01T22:00:00Z'))).toBe('W');
    expect(codeDayLetter(new Date('2026-12-05T06:00:00Z'))).toBe('S');
  });

  it('formats and normalises: case, spaces and hyphens don’t matter', () => {
    expect(formatCreatorCode('ADHI', 25, 'W')).toBe('ADHI-25-W');
    expect(normaliseCreatorCode('adhi 25-w')).toBe('ADHI25W');
  });

  it('numbers: a free one from 10–99, then 100–999 when all are taken', () => {
    const first = (min: number) => min;
    expect(freeNumber(new Set([10, 11]), first)).toBe(12);
    const allTwoDigit = new Set(Array.from({ length: 90 }, (_, i) => i + 10));
    expect(freeNumber(allTwoDigit, first)).toBe(100);
    for (let i = 0; i < 50; i++) {
      const n = freeNumber(new Set([10]));
      expect(n).toBeGreaterThanOrEqual(11);
      expect(n).toBeLessThanOrEqual(99);
    }
  });
});

describe('reel ranking (CR-11)', () => {
  const now = new Date('2026-12-02T06:00:00Z');
  const row = (id: string, creator: string | null, points: number, km: number, daysOld = 0) =>
    ({
      id,
      creator_id: creator,
      creator_points: creator ? points : null,
      distance_m: km * 1000,
      created_at: new Date(now.getTime() - daysOld * 86_400_000),
    }) as unknown as VideoRow;
  const rank = { distanceKm: 5, freshnessDays: 7, premiumBoost: 1 };

  it('popular: (points + 1) × nearness × freshness, as in the PRD example', () => {
    const a = row('A', 'c1', 120, 3, 2);
    const b = row('B', 'c2', 10, 0.5, 0);
    const c = row('C', 'c3', 300, 25, 1);
    expect(orderVideos([b, c, a], 'popular', rank, 2, now).map((r) => r.id)).toEqual([
      'A',
      'C',
      'B',
    ]);
  });

  it('shop videos and pre-programme videos rank with 0 points', () => {
    const shop = row('S', null, 0, 1);
    const creator = row('X', 'c1', 5, 1);
    expect(orderVideos([shop, creator], 'popular', rank, 2, now)[0]!.id).toBe('X');
  });

  it('at most N reels of one creator per page; the rest move to later pages', () => {
    const rows = ['a1', 'a2', 'a3', 'b1', 'c1'].map((id) => ({ id, c: id[0]! }));
    const out = capPerCreator(rows, (r) => r.c, 2, 3).map((r) => r.id);
    // Page 1: a1, a2, b1 (a3 waits); page 2: a3, c1.
    expect(out).toEqual(['a1', 'a2', 'b1', 'a3', 'c1']);
  });

  it('fills pages anyway when only one creator is left, so page boundaries hold', () => {
    const rows = ['a1', 'a2', 'a3', 'a4'].map((id) => ({ id, c: 'a' }));
    expect(capPerCreator(rows, (r) => r.c, 2, 3).map((r) => r.id)).toEqual([
      'a1',
      'a2',
      'a3',
      'a4',
    ]);
  });
});
