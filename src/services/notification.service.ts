import type { PrismaClient } from '@prisma/client';

export type NotificationType =
  | 'DEPOSIT_SUBMITTED'
  | 'DEPOSIT_APPROVED'
  | 'DEPOSIT_REJECTED'
  | 'TARGET_PROPOSED'
  | 'TARGET_APPROVED'
  | 'TARGET_REJECTED'
  | 'WITHDRAWAL_REQUESTED'
  | 'WITHDRAWAL_APPROVED'
  | 'WITHDRAWAL_REJECTED'
  | 'GOAL_UPDATED'
  | 'DAILY_REMINDER';

export class NotificationService {
  constructor(private readonly prisma: PrismaClient) {}

  async create(params: {
    savingsGroupId: string;
    recipientUserId: string;
    actorUserId?: string | null;
    type: NotificationType;
    title: string;
    message: string;
    entityType?: string;
    entityId?: string;
  }) {
    return this.prisma.webNotification.create({
      data: {
        savingsGroupId: params.savingsGroupId,
        recipientUserId: params.recipientUserId,
        actorUserId: params.actorUserId ?? null,
        type: params.type,
        title: params.title.slice(0, 120),
        message: params.message.slice(0, 500),
        entityType: params.entityType ?? null,
        entityId: params.entityId ?? null,
      },
    });
  }

  async listForUser(userId: string, limit = 40) {
    const [items, unreadCount] = await Promise.all([
      this.prisma.webNotification.findMany({
        where: { recipientUserId: userId },
        include: {
          actor: { select: { id: true, displayName: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      this.prisma.webNotification.count({
        where: { recipientUserId: userId, isRead: false },
      }),
    ]);

    return { items, unreadCount };
  }

  async countUnread(userId: string): Promise<number> {
    return this.prisma.webNotification.count({
      where: { recipientUserId: userId, isRead: false },
    });
  }

  async markRead(userId: string, notificationId: string): Promise<boolean> {
    const updated = await this.prisma.webNotification.updateMany({
      where: { id: notificationId, recipientUserId: userId, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    return updated.count > 0;
  }

  async markAllRead(userId: string): Promise<number> {
    const updated = await this.prisma.webNotification.updateMany({
      where: { recipientUserId: userId, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    return updated.count;
  }
}

