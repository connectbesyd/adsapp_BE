import type { PrismaService } from '../../../infra/prisma/prisma.service';
import type { YoutubeClient } from '../youtube.client';
import { VideoRecheckService } from './video-recheck.service';

type Row = {
  id: string;
  externalId: string;
  status: 'live' | 'unavailable';
  checkedAt: Date | null;
};

/** A tiny in-memory creator_videos table that understands the queries the service makes. */
function setup(rows: Row[], lookup: (externalId: string) => unknown) {
  const prisma = {
    creatorVideo: {
      findMany: jest.fn((args: { where: { id?: { notIn: string[] } }; take: number }) => {
        const cutoff = Date.parse('2026-12-09T00:00:00Z');
        const skip = new Set(args.where.id?.notIn ?? []);
        return Promise.resolve(
          rows
            .filter((r) => !skip.has(r.id))
            .filter((r) => r.checkedAt === null || r.checkedAt.getTime() < cutoff)
            .slice(0, args.take)
            .map(({ id, externalId, status }) => ({ id, externalId, status })),
        );
      }),
      updateMany: jest.fn(
        (args: { where: { id: string }; data: { status: Row['status']; checkedAt: Date } }) => {
          const row = rows.find((r) => r.id === args.where.id)!;
          row.status = args.data.status;
          row.checkedAt = args.data.checkedAt;
          return Promise.resolve({ count: 1 });
        },
      ),
    },
  };
  const youtube = { lookup: jest.fn((id: string) => Promise.resolve(lookup(id))) };
  const service = new VideoRecheckService(
    prisma as unknown as PrismaService,
    youtube as unknown as YoutubeClient,
  );
  service.pauseMs = 0;
  return { service, prisma, youtube };
}

const videos = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `v${i}`,
    externalId: `yt${i}`,
    status: 'live',
    checkedAt: null,
  }));

describe('VideoRecheckService (LIM-14)', () => {
  const now = new Date('2026-12-10T00:00:00Z');

  it('goes on batch after batch until no video is due', async () => {
    const rows = videos(1_200);
    const { service, prisma } = setup(rows, () => ({ title: 'ok' }));
    const result = await service.run(now);
    expect(result).toMatchObject({ checked: 1_200, stoppedEarly: false });
    expect(prisma.creatorVideo.findMany).toHaveBeenCalledTimes(3);
    expect(rows.every((r) => r.checkedAt === now)).toBe(true);
  });

  it('marks gone videos unavailable', async () => {
    const rows = videos(3);
    const { service } = setup(rows, (id) => (id === 'yt1' ? 'unavailable' : { title: 'ok' }));
    await expect(service.run(now)).resolves.toMatchObject({ checked: 3, unavailable: 1 });
    expect(rows[1]!.status).toBe('unavailable');
  });

  it('skips videos YouTube did not answer and never loops on them', async () => {
    const rows = videos(600);
    const { service } = setup(rows, (id) => (id === 'yt3' ? 'error' : { title: 'ok' }));
    const result = await service.run(now);
    expect(result).toMatchObject({ checked: 599, stoppedEarly: false });
    expect(rows[3]!.checkedAt).toBeNull();
  });

  it('stops when YouTube answers nothing in a whole batch', async () => {
    const rows = videos(1_000);
    const { service, prisma } = setup(rows, () => 'error');
    await expect(service.run(now)).resolves.toMatchObject({ checked: 0, stoppedEarly: true });
    expect(prisma.creatorVideo.findMany).toHaveBeenCalledTimes(1);
  });

  it('stops when the time budget is spent', async () => {
    const rows = videos(1_500);
    const { service } = setup(rows, () => ({ title: 'ok' }));
    const result = await service.run(now, 0);
    expect(result).toMatchObject({ checked: 500, stoppedEarly: true });
  });
});
