import type { PrismaClient } from '@prisma/client';
import type { MemberContext, SetupTwoMembersInput, SetupTwoMembersResult } from '../types/domain';
import { formatPkr, paisaToDecimalString, toPaisa } from '../utils/money';
import { normalizePhoneE164, toWaId } from '../utils/phone';
import { getKarachiDateKey, isValidTimeHHMM, KARACHI_TZ } from '../utils/time';
import { writeAuditLog } from './audit.service';

export class RegistrationService {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Registers exactly two friends and creates a private shared savings group.
   * Both members start in PENDING_CONFIRMATION until each explicitly confirms via WhatsApp.
   */
  async setupTwoMembers(input: SetupTwoMembersInput): Promise<SetupTwoMembersResult> {
    const phone1 = normalizePhoneE164(input.friend1Phone);
    const phone2 = normalizePhoneE164(input.friend2Phone);
    const waId1 = toWaId(phone1);
    const waId2 = toWaId(phone2);

    if (phone1 === phone2) {
      throw new Error('Friend 1 and Friend 2 must have two different WhatsApp phone numbers.');
    }

    if (!isValidTimeHHMM(input.reminderTime)) {
      throw new Error('Reminder time must be in 24-hour HH:MM format (e.g. 21:00).');
    }

    const dailyTargetPaisa = toPaisa(input.dailyTargetPkr);
    if (dailyTargetPaisa <= 0n) {
      throw new Error('Daily target must be greater than zero PKR.');
    }

    const todayPkt = getKarachiDateKey();

    return this.prisma.$transaction(async (tx) => {
      // Ensure we do not silently create duplicate groups for already-registered active pairs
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
        const existingPhones = existingGroup.members.map((m) => m.user.phoneE164).sort();
        const incomingPhones = [phone1, phone2].sort();
        if (
          existingPhones.length === 2 &&
          existingPhones[0] === incomingPhones[0] &&
          existingPhones[1] === incomingPhones[1]
        ) {
          return {
            groupId: existingGroup.id,
            groupStatus: existingGroup.status,
            members: existingGroup.members.map((m) => ({
              memberId: m.id,
              slotNumber: m.slotNumber,
              displayName: m.user.displayName,
              phoneE164: m.user.phoneE164,
              waId: m.user.waId,
              status: m.status,
            })),
            dailyTargetPkr: existingGroup.settings
              ? formatPkr(existingGroup.settings.dailyTargetAmount)
              : formatPkr(dailyTargetPaisa),
            reminderTime: existingGroup.settings?.defaultReminderTime ?? input.reminderTime,
          };
        }
        throw new Error(
          'A two-member Dosti Savings group already exists in this database with different phone numbers.'
        );
      }

      const user1 = await tx.user.upsert({
        where: { phoneE164: phone1 },
        update: { displayName: input.friend1Name.trim(), isActive: true },
        create: {
          phoneE164: phone1,
          waId: waId1,
          displayName: input.friend1Name.trim(),
        },
      });

      const user2 = await tx.user.upsert({
        where: { phoneE164: phone2 },
        update: { displayName: input.friend2Name.trim(), isActive: true },
        create: {
          phoneE164: phone2,
          waId: waId2,
          displayName: input.friend2Name.trim(),
        },
      });

      const group = await tx.savingsGroup.create({
        data: {
          name: input.groupName.trim() || 'Dosti Savings',
          currency: 'PKR',
          timezone: KARACHI_TZ,
          maxMembers: 2,
          status: 'PENDING_CONFIRMATION',
        },
      });

      const member1 = await tx.groupMember.create({
        data: {
          savingsGroupId: group.id,
          userId: user1.id,
          role: 'FOUNDER',
          slotNumber: 1,
          status: 'PENDING_CONFIRMATION',
        },
      });

      const member2 = await tx.groupMember.create({
        data: {
          savingsGroupId: group.id,
          userId: user2.id,
          role: 'MEMBER',
          slotNumber: 2,
          status: 'PENDING_CONFIRMATION',
        },
      });

      const targetDecimal = paisaToDecimalString(dailyTargetPaisa);

      await tx.savingsSettings.create({
        data: {
          savingsGroupId: group.id,
          dailyTargetAmount: targetDecimal,
          equalTargetEnforced: true,
          defaultReminderTime: input.reminderTime,
          remindersEnabled: true,
          targetEffectiveDate: todayPkt,
        },
      });

      await tx.reminder.createMany({
        data: [
          {
            savingsGroupId: group.id,
            memberId: member1.id,
            reminderTime: input.reminderTime,
            timezone: KARACHI_TZ,
            isEnabled: true,
          },
          {
            savingsGroupId: group.id,
            memberId: member2.id,
            reminderTime: input.reminderTime,
            timezone: KARACHI_TZ,
            isEnabled: true,
          },
        ],
      });

      await writeAuditLog(tx, {
        savingsGroupId: group.id,
        action: 'GROUP_INITIALIZED',
        entityType: 'savings_group',
        entityId: group.id,
        metadata: {
          memberCount: 2,
          dailyTargetPkr: targetDecimal,
          reminderTime: input.reminderTime,
          timezone: KARACHI_TZ,
        },
      });

      return {
        groupId: group.id,
        groupStatus: group.status,
        members: [
          {
            memberId: member1.id,
            slotNumber: 1,
            displayName: user1.displayName,
            phoneE164: user1.phoneE164,
            waId: user1.waId,
            status: member1.status,
          },
          {
            memberId: member2.id,
            slotNumber: 2,
            displayName: user2.displayName,
            phoneE164: user2.phoneE164,
            waId: user2.waId,
            status: member2.status,
          },
        ],
        dailyTargetPkr: formatPkr(dailyTargetPaisa),
        reminderTime: input.reminderTime,
      };
    });
  }

  /**
   * Authorizes an incoming WhatsApp sender strictly by registered wa_id / E.164 phone.
   * Logs unauthorized access attempts to audit_logs and returns null.
   */
  async authorizeSender(rawWaId: string): Promise<MemberContext | null> {
    let normalizedWaId: string;
    try {
      normalizedWaId = toWaId(rawWaId);
    } catch {
      await writeAuditLog(this.prisma, {
        actorWaId: rawWaId.slice(0, 30),
        action: 'UNAUTHORIZED_ACCESS_INVALID_PHONE',
        entityType: 'security',
      });
      return null;
    }

    const user = await this.prisma.user.findUnique({
      where: { waId: normalizedWaId },
      include: {
        memberships: {
          where: { status: { in: ['PENDING_CONFIRMATION', 'ACTIVE'] } },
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

    if (!user || !user.isActive || user.memberships.length === 0) {
      await writeAuditLog(this.prisma, {
        actorWaId: normalizedWaId,
        action: 'UNAUTHORIZED_ACCESS_REJECTED',
        entityType: 'security',
      });
      return null;
    }

    const membership = user.memberships[0];
    const group = membership.savingsGroup;
    if (group.members.length > 2) {
      await writeAuditLog(this.prisma, {
        savingsGroupId: group.id,
        actorUserId: user.id,
        actorWaId: normalizedWaId,
        action: 'SECURITY_GROUP_MEMBER_LIMIT_VIOLATION',
        entityType: 'savings_group',
        entityId: group.id,
      });
      return null;
    }

    const partner = group.members.find((m) => m.id !== membership.id) ?? null;

    return {
      user,
      member: membership,
      group,
      partner,
    };
  }

  async touchInboundTimestamp(memberId: string, timestamp: Date = new Date()): Promise<void> {
    await this.prisma.groupMember.update({
      where: { id: memberId },
      data: { lastInboundAt: timestamp },
    });
  }

  /**
   * Confirms a member's registration. When BOTH members confirm, the shared group
   * transitions to ACTIVE and records activation timestamp.
   */
  async confirmMemberRegistration(ctx: MemberContext): Promise<{
    alreadyConfirmed: boolean;
    groupActivatedNow: boolean;
    partnerConfirmed: boolean;
  }> {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.groupMember.findUniqueOrThrow({
        where: { id: ctx.member.id },
      });

      const alreadyConfirmed = current.status === 'ACTIVE';
      const now = new Date();

      if (!alreadyConfirmed) {
        await tx.groupMember.update({
          where: { id: ctx.member.id },
          data: { status: 'ACTIVE', confirmedAt: now },
        });

        await writeAuditLog(tx, {
          savingsGroupId: ctx.group.id,
          actorUserId: ctx.user.id,
          actorWaId: ctx.user.waId,
          action: 'MEMBER_REGISTRATION_CONFIRMED',
          entityType: 'group_member',
          entityId: ctx.member.id,
        });
      }

      const allMembers = await tx.groupMember.findMany({
        where: { savingsGroupId: ctx.group.id },
      });

      const activeCount = allMembers.filter((m) => m.status === 'ACTIVE').length;
      const partnerConfirmed = allMembers.some(
        (m) => m.id !== ctx.member.id && m.status === 'ACTIVE'
      );

      let groupActivatedNow = false;
      if (allMembers.length === 2 && activeCount === 2 && ctx.group.status !== 'ACTIVE') {
        const updatedGroup = await tx.savingsGroup.updateMany({
          where: { id: ctx.group.id, status: 'PENDING_CONFIRMATION' },
          data: { status: 'ACTIVE', activatedAt: now },
        });

        if (updatedGroup.count === 1) {
          groupActivatedNow = true;
          await tx.savingsSettings.update({
            where: { savingsGroupId: ctx.group.id },
            data: { targetEffectiveDate: getKarachiDateKey(now) },
          });
          await writeAuditLog(tx, {
            savingsGroupId: ctx.group.id,
            actorUserId: ctx.user.id,
            actorWaId: ctx.user.waId,
            action: 'GROUP_ACTIVATED',
            entityType: 'savings_group',
            entityId: ctx.group.id,
          });
        }
      }

      return { alreadyConfirmed, groupActivatedNow, partnerConfirmed };
    });
  }
}

