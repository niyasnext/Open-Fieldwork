import type { PrismaService } from '../common/prisma';

/** Deletes sessions that have ended, the oldest first and at most `limit` of them; returns how many. */
export async function deleteExpiredSessions(db: PrismaService, limit = 1000, now = new Date()) {
  const expired = await db.session.findMany({
    where: { expiresAt: { lte: now } },
    orderBy: { expiresAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  if (!expired.length) return 0;
  return (await db.session.deleteMany({ where: { id: { in: expired.map((session) => session.id) } } })).count;
}
