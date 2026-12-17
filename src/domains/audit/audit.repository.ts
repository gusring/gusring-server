import { prisma } from '../../config/prisma.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { LOGIN_ACTIONS, type ListAuditQuery } from './audit.schema.js';

export const auditRepository = {
  /** detail에는 피드백 본문 같은 이용자 글을 넣지 않는다 */
  log: (actor: string, action: string, target: string | null = null, detail?: Prisma.InputJsonValue) =>
    prisma().adminAuditLog.create({ data: { actor, action, target, detail } }),

  findPage: async (q: ListAuditQuery) => {
    const byGroup: Prisma.StringFilter | undefined = !q.group
      ? undefined
      : q.group === 'login'
        ? { in: LOGIN_ACTIONS }
        : { startsWith: `${q.group}.` };
    const where: Prisma.AdminAuditLogWhereInput = { actor: q.actor, action: q.action ?? byGroup };
    const [total, rows] = await Promise.all([
      prisma().adminAuditLog.count({ where }),
      prisma().adminAuditLog.findMany({ where, orderBy: { id: 'desc' }, skip: q.offset, take: q.limit }),
    ]);
    return { total, items: rows.map((r) => ({ ...r, id: r.id.toString() })) };
  },
};
