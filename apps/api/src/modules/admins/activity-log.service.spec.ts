import { activityLogQuerySchema } from '@adsapp/shared';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { argOf } from '../../testing/mock-args';
import type { RequestUser } from '../auth/decorators';
import { ActivityLogService } from './activity-log.service';

type FindArgs = { where: { AND: unknown[] }; take: number; orderBy: unknown };

describe('ActivityLogService (A-16)', () => {
  const activityLog = { findMany: jest.fn() };
  const service = new ActivityLogService({ activityLog } as unknown as PrismaService);
  const as = (role: RequestUser['role']): RequestUser => ({ id: 'me', role, sessionId: 's' });
  const parse = (q: Record<string, unknown> = {}) => activityLogQuerySchema.parse(q);
  const row = (id: number) => ({
    id: BigInt(id),
    action: 'admin.invite',
    targetType: 'user',
    targetId: 'u1',
    before: null,
    after: { role: 'support' },
    ip: '1.2.3.4',
    createdAt: new Date('2026-11-22T10:00:00Z'),
    actor: { id: 'a1', name: 'Asha', email: 'asha@adsapp.in', role: 'admin' },
  });
  const scopeOf = () => argOf<FindArgs>(activityLog.findMany).where.AND[0];

  beforeEach(() => {
    jest.clearAllMocks();
    activityLog.findMany.mockResolvedValue([]);
  });

  describe('who sees what (privilege matrix)', () => {
    it.each(['super_admin', 'admin'] as const)('%s sees every entry', async (role) => {
      await service.list(as(role), parse());
      expect(scopeOf()).toEqual({});
    });

    it('a manager sees their own and the support team’s', async () => {
      await service.list(as('manager'), parse());
      expect(scopeOf()).toEqual({
        OR: [{ actorId: 'me' }, { actor: { role: { in: ['support'] } } }],
      });
    });

    it('support sees only their own actions', async () => {
      await service.list(as('support'), parse());
      expect(scopeOf()).toEqual({ actorId: 'me' });
    });

    it('filters narrow the visible entries and never widen them', async () => {
      await service.list(as('support'), parse({ actorId: '0195a1b2-0000-7000-8000-000000000001' }));
      const { AND } = argOf<FindArgs>(activityLog.findMany).where;
      expect(AND).toEqual([{ actorId: 'me' }, { actorId: '0195a1b2-0000-7000-8000-000000000001' }]);
    });
  });

  describe('filters', () => {
    it('builds them from the query', async () => {
      await service.list(
        as('admin'),
        parse({
          action: 'admin.',
          targetType: 'user',
          targetId: 'u1',
          from: '2026-11-01T00:00:00Z',
          to: '2026-11-30T00:00:00Z',
        }),
      );
      expect(argOf<FindArgs>(activityLog.findMany).where.AND[1]).toEqual({
        action: { startsWith: 'admin.' },
        targetType: 'user',
        targetId: 'u1',
        createdAt: { gte: new Date('2026-11-01T00:00:00Z'), lte: new Date('2026-11-30T00:00:00Z') },
      });
    });

    it('rejects a bad range, cursor or page size', () => {
      expect(
        activityLogQuerySchema.safeParse({
          from: '2026-12-01T00:00:00Z',
          to: '2026-11-01T00:00:00Z',
        }).success,
      ).toBe(false);
      expect(activityLogQuerySchema.safeParse({ cursor: 'abc' }).success).toBe(false);
      expect(activityLogQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
      expect(activityLogQuerySchema.safeParse({ actorId: 'not-a-uuid' }).success).toBe(false);
    });
  });

  describe('pages', () => {
    it('returns the newest first, 50 by default, with no next page when it all fits', async () => {
      activityLog.findMany.mockResolvedValue([row(7), row(6)]);
      const page = await service.list(as('admin'), parse());
      const args = argOf<FindArgs>(activityLog.findMany);
      expect(args.orderBy).toEqual({ id: 'desc' });
      expect(args.take).toBe(51);
      expect(page.nextCursor).toBeNull();
      expect(page.entries[0]).toEqual({
        id: '7',
        createdAt: '2026-11-22T10:00:00.000Z',
        action: 'admin.invite',
        actor: { id: 'a1', name: 'Asha', email: 'asha@adsapp.in', role: 'admin' },
        targetType: 'user',
        targetId: 'u1',
        before: null,
        after: { role: 'support' },
        ip: '1.2.3.4',
      });
    });

    it('gives the id of the last entry as the cursor when there are more', async () => {
      activityLog.findMany.mockResolvedValue([row(9), row(8), row(7)]);
      const page = await service.list(as('admin'), parse({ limit: '2' }));
      expect(page.entries.map((e) => e.id)).toEqual(['9', '8']);
      expect(page.nextCursor).toBe('8');
    });

    it('continues after the cursor', async () => {
      await service.list(as('admin'), parse({ cursor: '8' }));
      expect(argOf<FindArgs>(activityLog.findMany).where.AND[1]).toEqual({ id: { lt: 8n } });
    });

    it('shows system entries with no actor', async () => {
      activityLog.findMany.mockResolvedValue([{ ...row(1), actor: null }]);
      const page = await service.list(as('super_admin'), parse());
      expect(page.entries[0]?.actor).toBeNull();
    });
  });
});
