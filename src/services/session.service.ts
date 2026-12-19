import type { Prisma, PrismaClient } from '@prisma/client';
import { addMinutes } from '../utils/time';

export type SessionFlow =
  | 'ADD_DAILY'
  | 'ADD_EXTRA'
  | 'SET_TARGET'
  | 'WITHDRAW'
  | 'ADJUST'
  | 'REMINDER_TIME';

export interface ActiveSession {
  flow: SessionFlow;
  step: string;
  data: Record<string, unknown>;
}

/**
 * Stores multi-step WhatsApp conversation state directly in PostgreSQL
 * (never in-memory maps), so container restarts never drop user flows.
 */
export class SessionService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly ttlMinutes = 30
  ) {}

  async get(userId: string, groupId: string): Promise<ActiveSession | null> {
    const record = await this.prisma.conversationSession.findUnique({
      where: {
        userId_savingsGroupId: {
          userId,
          savingsGroupId: groupId,
        },
      },
    });

    if (!record) return null;

    if (record.expiresAt.getTime() < Date.now()) {
      await this.clear(userId, groupId);
      return null;
    }

    return {
      flow: record.flow as SessionFlow,
      step: record.step,
      data: (record.data as Record<string, unknown>) ?? {},
    };
  }

  async set(
    userId: string,
    groupId: string,
    session: ActiveSession
  ): Promise<void> {
    const expiresAt = addMinutes(new Date(), this.ttlMinutes);
    await this.prisma.conversationSession.upsert({
      where: {
        userId_savingsGroupId: {
          userId,
          savingsGroupId: groupId,
        },
      },
      update: {
        flow: session.flow,
        step: session.step,
        data: session.data as Prisma.InputJsonValue,
        expiresAt,
      },
      create: {
        userId,
        savingsGroupId: groupId,
        flow: session.flow,
        step: session.step,
        data: session.data as Prisma.InputJsonValue,
        expiresAt,
      },
    });
  }

  async clear(userId: string, groupId: string): Promise<void> {
    await this.prisma.conversationSession
      .delete({
        where: {
          userId_savingsGroupId: {
            userId,
            savingsGroupId: groupId,
          },
        },
      })
      .catch(() => {
        // Ignore if session already cleared
      });
  }
}

