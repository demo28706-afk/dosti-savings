import crypto from 'node:crypto';
import { Algorithm, hash, verify } from '@node-rs/argon2';
import type { PrismaClient } from '@prisma/client';
import type { MemberContext } from '../types/domain';
import { paisaToDecimalString, toPaisa } from '../utils/money';
import { normalizePhoneE164, toWaId } from '../utils/phone';
import { getKarachiDateKey, isValidTimeHHMM, KARACHI_TZ } from '../utils/time';
import { writeAuditLog } from './audit.service';

export const SESSION_COOKIE_NAME = 'dosti_session';

const ARGON2ID_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456, // 19 MiB (OWASP recommended baseline)
  timeCost: 2,
  parallelism: 1,
};

export async function hashPassword(plainPassword: string): Promise<string> {
  return hash(plainPassword, ARGON2ID_OPTIONS);
}

export async function verifyPassword(passwordHash: string, plainPassword: string): Promise<boolean> {
  try {
    return await verify(passwordHash, plainPassword);
  } catch {
    return false;
  }
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function normalizeUsername(input: string): string {
  return input.trim().toLowerCase();
}

export interface WebUserProfile {
  id: string;
  memberId: string;
  slotNumber: number;
  username: string;
  displayName: string;
  groupId: string;
  groupName: string;
  groupStatus: string;
  currency: string;
  timezone: string;
  partner: {
    id: string;
    memberId: string;
    displayName: string;
    slotNumber: number;
  } | null;
}

export interface SetupWebUsersInput {
  groupName?: string;
  dailyTargetPkr?: number;
  savingsGoalPkr?: number;
  reminderTime?: string;
  friend1: {
    displayName: string;
    username: string;
    password: string;
    phone?: string;
  };
  friend2: {
    displayName: string;
    username: string;
    password: string;
    phone?: string;
  };
}

export function toWebUserProfile(ctx: MemberContext): WebUserProfile {
  return {
    id: ctx.user.id,
    memberId: ctx.member.id,
    slotNumber: ctx.member.slotNumber,
    username: ctx.user.username ?? '',
    displayName: ctx.user.displayName,
    groupId: ctx.group.id,
    groupName: ctx.group.name,
    groupStatus: ctx.group.status,
    currency: ctx.group.currency,
    timezone: ctx.group.timezone,
    partner: ctx.partner
      ? {
          id: ctx.partner.user.id,
          memberId: ctx.partner.id,
          displayName: ctx.partner.user.displayName,
          slotNumber: ctx.partner.slotNumber,
        }
      : null,
  };
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly statusCode = 401
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly sessionDays = 7
  ) {}

  async getSetupStatus(): Promise<{
    hasGroup: boolean;
    memberCount: number;
    webAccountsReady: boolean;
  }> {
    const group = await this.prisma.savingsGroup.findFirst({
      include: {
        members: {
          include: {
            user: {
              select: { id: true, username: true, passwordHash: true, isActive: true },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    if (!group) {
      return { hasGroup: false, memberCount: 0, webAccountsReady: false };
    }

    const readyCount = group.members.filter(
      (m) => m.user.isActive && Boolean(m.user.username) && Boolean(m.user.passwordHash)
    ).length;

    return {
      hasGroup: true,
      memberCount: group.members.length,
      webAccountsReady: readyCount === 2,
    };
  }

  /**
   * Authenticates a registered member using Argon2id and creates a hashed DB session.
   */
  async login(
    rawUsername: string,
    plainPassword: string,
    userAgent?: string
  ): Promise<{ token: string; expiresAt: Date; profile: WebUserProfile; ctx: MemberContext }> {
    const username = normalizeUsername(rawUsername);
    if (!username || !plainPassword) {
      throw new AuthError('Username and password are required.', 400);
    }

    const user = await this.prisma.user.findUnique({
      where: { username },
      include: {
        memberships: {
          where: { status: { in: ['ACTIVE', 'PENDING_CONFIRMATION'] } },
          include: {
            savingsGroup: {
              include: {
                settings: true,
                members: {
                  include: { user: true },
                  orderBy: { slotNumber: 'asc' },
                },
              },
            },
          },
          orderBy: { createdAt: 'asc' },
          take: 1,
        },
      },
    });

    if (!user || !user.isActive || !user.passwordHash || user.memberships.length === 0) {
      await writeAuditLog(this.prisma, {
        action: 'WEB_LOGIN_FAILED',
        entityType: 'security',
        metadata: { username, reason: 'user_not_found_or_disabled' },
      });
      throw new AuthError('Invalid username or password.', 401);
    }

    const passwordValid = await verifyPassword(user.passwordHash, plainPassword);
    if (!passwordValid) {
      await writeAuditLog(this.prisma, {
        savingsGroupId: user.memberships[0].savingsGroupId,
        actorUserId: user.id,
        action: 'WEB_LOGIN_FAILED',
        entityType: 'security',
        metadata: { username, reason: 'invalid_password' },
      });
      throw new AuthError('Invalid username or password.', 401);
    }

    const membership = user.memberships[0];
    const group = membership.savingsGroup;

    if (group.members.length > 2) {
      throw new AuthError('Group member limit violation. Access blocked.', 403);
    }

    const partner = group.members.find((m) => m.id !== membership.id) ?? null;
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.sessionDays * 24 * 60 * 60 * 1000);

    await this.prisma.$transaction(async (tx) => {
      await tx.webSession.create({
        data: {
          tokenHash,
          userId: user.id,
          userAgent: userAgent?.slice(0, 255) ?? null,
          expiresAt,
          lastSeenAt: now,
        },
      });

      await tx.user.update({
        where: { id: user.id },
        data: { lastLoginAt: now },
      });

      await writeAuditLog(tx, {
        savingsGroupId: group.id,
        actorUserId: user.id,
        action: 'WEB_LOGIN_SUCCESS',
        entityType: 'web_session',
        metadata: { username },
      });
    });

    const ctx: MemberContext = { user, member: membership, group, partner };
    return {
      token: rawToken,
      expiresAt,
      profile: toWebUserProfile(ctx),
      ctx,
    };
  }

  /**
   * Resolves the authenticated MemberContext from an opaque HTTP-only cookie token.
   */
  async getSessionContext(rawToken: string | undefined): Promise<MemberContext | null> {
    if (!rawToken || rawToken.length < 20) return null;

    const tokenHash = hashSessionToken(rawToken);
    const session = await this.prisma.webSession.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: {
            memberships: {
              where: { status: { in: ['ACTIVE', 'PENDING_CONFIRMATION'] } },
              include: {
                savingsGroup: {
                  include: {
                    settings: true,
                    members: {
                      include: { user: true },
                      orderBy: { slotNumber: 'asc' },
                    },
                  },
                },
              },
              orderBy: { createdAt: 'asc' },
              take: 1,
            },
          },
        },
      },
    });

    if (!session) return null;

    const now = new Date();
    if (session.expiresAt.getTime() <= now.getTime()) {
      await this.prisma.webSession.delete({ where: { id: session.id } }).catch(() => {});
      return null;
    }

    if (!session.user.isActive || session.user.memberships.length === 0) {
      return null;
    }

    const membership = session.user.memberships[0];
    const group = membership.savingsGroup;
    if (group.members.length > 2) return null;

    // Throttle lastSeenAt updates to every 5 minutes
    if (now.getTime() - session.lastSeenAt.getTime() > 5 * 60 * 1000) {
      await this.prisma.webSession
        .update({ where: { id: session.id }, data: { lastSeenAt: now } })
        .catch(() => {});
    }

    const partner = group.members.find((m) => m.id !== membership.id) ?? null;
    return {
      user: session.user,
      member: membership,
      group,
      partner,
    };
  }

  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;
    const tokenHash = hashSessionToken(rawToken);
    await this.prisma.webSession.deleteMany({ where: { tokenHash } });
  }

  /**
   * Safe first-time setup command that creates OR upgrades the exact two member accounts
   * with Argon2id hashed passwords. NEVER deletes existing savings data or creates fake deposits.
   */
  async setupTwoWebAccounts(input: SetupWebUsersInput): Promise<{
    groupId: string;
    groupName: string;
    members: Array<{ slotNumber: number; displayName: string; username: string }>;
  }> {
    const u1 = normalizeUsername(input.friend1.username);
    const u2 = normalizeUsername(input.friend2.username);

    if (!/^[a-z0-9._-]{3,32}$/.test(u1) || !/^[a-z0-9._-]{3,32}$/.test(u2)) {
      throw new AuthError(
        'Usernames must be 3-32 characters (lowercase letters, numbers, dot, underscore, hyphen).',
        400
      );
    }
    if (u1 === u2) {
      throw new AuthError('Friend 1 and Friend 2 must have different usernames.', 400);
    }
    if (input.friend1.password.length < 8 || input.friend2.password.length < 8) {
      throw new AuthError('Passwords must be at least 8 characters long.', 400);
    }

    const reminderTime = input.reminderTime ?? '21:00';
    if (!isValidTimeHHMM(reminderTime)) {
      throw new AuthError('Reminder time must be HH:MM (24-hour PKT).', 400);
    }

    const [hash1, hash2] = await Promise.all([
      hashPassword(input.friend1.password),
      hashPassword(input.friend2.password),
    ]);

    const todayKey = getKarachiDateKey();
    const dailyTargetPaisa = toPaisa(input.dailyTargetPkr ?? 200);
    const goalPaisa =
      input.savingsGoalPkr !== undefined && input.savingsGoalPkr > 0
        ? toPaisa(input.savingsGoalPkr)
        : null;

    return this.prisma.$transaction(async (tx) => {
      const existingGroup = await tx.savingsGroup.findFirst({
        include: {
          members: {
            include: { user: true },
            orderBy: { slotNumber: 'asc' },
          },
          settings: true,
        },
        orderBy: { createdAt: 'asc' },
      });

      if (existingGroup) {
        if (existingGroup.members.length !== 2) {
          throw new AuthError(
            `Expected exactly 2 members in existing group, found ${existingGroup.members.length}.`,
            400
          );
        }

        const [m1, m2] = existingGroup.members;
        const now = new Date();

        await tx.user.update({
          where: { id: m1.userId },
          data: {
            displayName: input.friend1.displayName.trim(),
            username: u1,
            passwordHash: hash1,
            isActive: true,
          },
        });
        await tx.user.update({
          where: { id: m2.userId },
          data: {
            displayName: input.friend2.displayName.trim(),
            username: u2,
            passwordHash: hash2,
            isActive: true,
          },
        });

        // Activate group & members for web access without touching financial records
        await tx.groupMember.updateMany({
          where: { savingsGroupId: existingGroup.id },
          data: { status: 'ACTIVE', confirmedAt: now },
        });
        await tx.savingsGroup.update({
          where: { id: existingGroup.id },
          data: {
            status: 'ACTIVE',
            activatedAt: existingGroup.activatedAt ?? now,
            ...(input.groupName ? { name: input.groupName.trim() } : {}),
          },
        });

        if (goalPaisa !== null && existingGroup.settings) {
          await tx.savingsSettings.update({
            where: { savingsGroupId: existingGroup.id },
            data: { savingsGoalAmount: paisaToDecimalString(goalPaisa) },
          });
        }

        await writeAuditLog(tx, {
          savingsGroupId: existingGroup.id,
          action: 'WEB_ACCOUNTS_CONFIGURED',
          entityType: 'savings_group',
          entityId: existingGroup.id,
          metadata: { usernames: [u1, u2] },
        });

        return {
          groupId: existingGroup.id,
          groupName: input.groupName?.trim() || existingGroup.name,
          members: [
            { slotNumber: 1, displayName: input.friend1.displayName.trim(), username: u1 },
            { slotNumber: 2, displayName: input.friend2.displayName.trim(), username: u2 },
          ],
        };
      }

      // Fresh group creation — strictly 2 members
      const phone1 = input.friend1.phone
        ? normalizePhoneE164(input.friend1.phone)
        : '+923000000001';
      const phone2 = input.friend2.phone
        ? normalizePhoneE164(input.friend2.phone)
        : '+923000000002';

      if (phone1 === phone2) {
        throw new AuthError('Friend 1 and Friend 2 must have different phone identifiers.', 400);
      }

      const now = new Date();
      const user1 = await tx.user.create({
        data: {
          phoneE164: phone1,
          waId: toWaId(phone1),
          displayName: input.friend1.displayName.trim(),
          username: u1,
          passwordHash: hash1,
          isActive: true,
        },
      });
      const user2 = await tx.user.create({
        data: {
          phoneE164: phone2,
          waId: toWaId(phone2),
          displayName: input.friend2.displayName.trim(),
          username: u2,
          passwordHash: hash2,
          isActive: true,
        },
      });

      const group = await tx.savingsGroup.create({
        data: {
          name: input.groupName?.trim() || 'Dosti Savings',
          currency: 'PKR',
          timezone: KARACHI_TZ,
          maxMembers: 2,
          status: 'ACTIVE',
          activatedAt: now,
        },
      });

      const member1 = await tx.groupMember.create({
        data: {
          savingsGroupId: group.id,
          userId: user1.id,
          role: 'FOUNDER',
          slotNumber: 1,
          status: 'ACTIVE',
          confirmedAt: now,
        },
      });
      const member2 = await tx.groupMember.create({
        data: {
          savingsGroupId: group.id,
          userId: user2.id,
          role: 'MEMBER',
          slotNumber: 2,
          status: 'ACTIVE',
          confirmedAt: now,
        },
      });

      await tx.savingsSettings.create({
        data: {
          savingsGroupId: group.id,
          dailyTargetAmount: paisaToDecimalString(dailyTargetPaisa),
          savingsGoalAmount: goalPaisa ? paisaToDecimalString(goalPaisa) : null,
          equalTargetEnforced: true,
          defaultReminderTime: reminderTime,
          remindersEnabled: true,
          targetEffectiveDate: todayKey,
        },
      });

      await tx.reminder.createMany({
        data: [
          {
            savingsGroupId: group.id,
            memberId: member1.id,
            reminderTime,
            timezone: KARACHI_TZ,
            isEnabled: true,
          },
          {
            savingsGroupId: group.id,
            memberId: member2.id,
            reminderTime,
            timezone: KARACHI_TZ,
            isEnabled: true,
          },
        ],
      });

      await writeAuditLog(tx, {
        savingsGroupId: group.id,
        action: 'WEB_GROUP_INITIALIZED',
        entityType: 'savings_group',
        entityId: group.id,
        metadata: {
          usernames: [u1, u2],
          dailyTargetPkr: paisaToDecimalString(dailyTargetPaisa),
          savingsGoalPkr: goalPaisa ? paisaToDecimalString(goalPaisa) : null,
        },
      });

      return {
        groupId: group.id,
        groupName: group.name,
        members: [
          { slotNumber: 1, displayName: user1.displayName, username: u1 },
          { slotNumber: 2, displayName: user2.displayName, username: u2 },
        ],
      };
    });
  }
}

