import type { Prisma, PrismaClient } from '@prisma/client';

type DbClient = PrismaClient | Prisma.TransactionClient;

export interface AuditEntry {
  savingsGroupId?: string | null;
  actorUserId?: string | null;
  actorWaId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Prisma.InputJsonValue;
}

export async function writeAuditLog(db: DbClient, entry: AuditEntry): Promise<void> {
  await db.auditLog.create({
    data: {
      savingsGroupId: entry.savingsGroupId ?? null,
      actorUserId: entry.actorUserId ?? null,
      actorWaId: entry.actorWaId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      metadata: entry.metadata,
    },
  });
}

