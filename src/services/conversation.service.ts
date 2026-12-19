import type { PaymentMethod } from '@prisma/client';
import type { MemberContext, ParsedInboundMessage, ReportPeriod } from '../types/domain';
import {
  formatContributionType,
  formatPaymentMethod,
  parseAffirmative,
  parseNegative,
  parsePaymentMethod,
  parseSkipKeyword,
  sanitizeUserText,
} from '../utils/i18n';
import { clampZero, formatPkr, parseUserAmountPkr, toPaisa } from '../utils/money';
import { formatKarachiDateTime, isValidTimeHHMM } from '../utils/time';
import { formatCombinedReportMessage, formatPersonalReportMessage } from './calculations.service';
import type { RegistrationService } from './registration.service';
import { SavingsError, type SavingsService } from './savings.service';
import type { ActiveSession, SessionService } from './session.service';
import type { ReceiptStorage } from './storage.service';
import type { WhatsAppClient } from './whatsapp.service';

export class ConversationService {
  constructor(
    private readonly registration: RegistrationService,
    private readonly savings: SavingsService,
    private readonly sessions: SessionService,
    private readonly whatsapp: WhatsAppClient,
    private readonly storage: ReceiptStorage
  ) {}

  async handleMessage(
    ctx: MemberContext,
    message: ParsedInboundMessage,
    webhookEventId: string
  ): Promise<void> {
    if (message.type === 'unsupported') {
      await this.whatsapp.sendText(
        ctx.user.waId,
        'Unsupported message type. Please send text, tap a menu button, or send a receipt image (JPEG/PNG/WEBP).'
      );
      return;
    }

    const replyId = message.replyId?.trim();
    const text = message.text ? sanitizeUserText(message.text, 400) : '';
    const lowerText = text.toLowerCase();

    // Global escape hatch: cancel any active flow
    if (lowerText === '/cancel' || lowerText === 'cancel' || replyId === 'flow:cancel') {
      await this.sessions.clear(ctx.user.id, ctx.group.id);
      await this.whatsapp.sendText(ctx.user.waId, 'Action cancelled. Reply /menu to see all options.');
      return;
    }

    // Registration confirmation gate (must work before group becomes ACTIVE)
    if (replyId === 'reg:confirm' || lowerText === '/confirm' || (ctx.member.status !== 'ACTIVE' && parseAffirmative(lowerText))) {
      await this.handleRegistrationConfirm(ctx);
      return;
    }

    if (ctx.group.status !== 'ACTIVE' || ctx.member.status !== 'ACTIVE') {
      await this.sendRegistrationPrompt(ctx);
      return;
    }

    // Handle direct interactive action IDs (always prioritized over active session)
    if (replyId && (await this.handleActionReply(ctx, replyId))) {
      return;
    }

    // Handle direct slash/menu/reset commands (also cancel stale session)
    if (lowerText.startsWith('/') || ['hi', 'hello', 'hey', 'salam', 'assalam', 'aoa', 'menu'].includes(lowerText)) {
      await this.sessions.clear(ctx.user.id, ctx.group.id);
      await this.handleCommand(ctx, text);
      return;
    }

    // Continue active multi-step session (text, image, or session button)
    const activeSession = await this.sessions.get(ctx.user.id, ctx.group.id);
    if (activeSession) {
      await this.continueSession(ctx, activeSession, message, webhookEventId);
      return;
    }

    // Natural English & Roman Urdu intent matching
    if (await this.handleNaturalIntent(ctx, text)) {
      return;
    }

    // Helpful fallback with main menu
    await this.sendMainMenu(ctx, 'I did not understand that. Pick an option from the menu below or reply /help.');
  }

  // ===========================================================================
  // Registration Flow
  // ===========================================================================

  private async sendRegistrationPrompt(ctx: MemberContext): Promise<void> {
    const dailyTarget = ctx.group.settings ? formatPkr(ctx.group.settings.dailyTargetAmount) : 'Rs. 200';
    const partnerName = ctx.partner?.user.displayName ?? 'your friend';

    if (ctx.member.status !== 'ACTIVE') {
      await this.whatsapp.sendInteractiveButtons({
        toWaId: ctx.user.waId,
        headerText: 'Dosti Savings Setup',
        bodyText:
          `Assalam-o-Alaikum ${ctx.user.displayName}!\n\n` +
          `You are invited to join the private *${ctx.group.name}* group with *${partnerName}*.\n` +
          `Initial equal daily target: ${dailyTarget} per member.\n\n` +
          `Note: Dosti Savings tracks your shared savings ledger (JazzCash/Easypaisa/Other). It does not move money automatically.\n\n` +
          `Please confirm your registration to activate.`,
        buttons: [{ id: 'reg:confirm', title: 'Confirm Join' }],
        footerText: 'Both members must confirm',
      });
      return;
    }

    await this.whatsapp.sendText(
      ctx.user.waId,
      `Your registration is confirmed! Waiting for *${partnerName}* to confirm joining Dosti Savings.`
    );
  }

  private async handleRegistrationConfirm(ctx: MemberContext): Promise<void> {
    const result = await this.registration.confirmMemberRegistration(ctx);

    if (result.groupActivatedNow) {
      const targetStr = ctx.group.settings ? formatPkr(ctx.group.settings.dailyTargetAmount) : 'Rs. 200';
      await this.whatsapp.sendText(
        ctx.user.waId,
        `Dosti Savings is now ACTIVE!\nEqual daily target: ${targetStr} per member.\nDefault reminder: ${ctx.group.settings?.defaultReminderTime ?? '21:00'} PKT.`
      );
      if (ctx.partner) {
        await this.whatsapp
          .sendText(
            ctx.partner.user.waId,
            `${ctx.user.displayName} confirmed registration! *Dosti Savings* is now ACTIVE. Reply /menu to start saving together.`
          )
          .catch(() => {});
      }
      await this.sendMainMenu(ctx);
      return;
    }

    if (result.alreadyConfirmed) {
      if (ctx.group.status === 'ACTIVE') {
        await this.sendMainMenu(ctx, 'Your account is already active!');
      } else {
        await this.whatsapp.sendText(
          ctx.user.waId,
          `Already confirmed! Waiting for ${ctx.partner?.user.displayName ?? 'your friend'} to confirm.`
        );
      }
      return;
    }

    await this.whatsapp.sendText(
      ctx.user.waId,
      `Thank you, ${ctx.user.displayName}! Your registration is confirmed.\nWaiting for *${ctx.partner?.user.displayName ?? 'your friend'}* to confirm.`
    );
    if (ctx.partner) {
      await this.whatsapp
        .sendText(
          ctx.partner.user.waId,
          `${ctx.user.displayName} has confirmed joining Dosti Savings! Please reply /confirm to activate the group.`
        )
        .catch(() => {});
    }
  }

  // ===========================================================================
  // Menus & Help
  // ===========================================================================

  async sendMainMenu(ctx: MemberContext, intro?: string): Promise<void> {
    const target = ctx.group.settings ? formatPkr(ctx.group.settings.dailyTargetAmount) : 'Rs. 200';
    const bodyText =
      (intro ? `${intro}\n\n` : '') +
      `Assalam-o-Alaikum *${ctx.user.displayName}*!\n` +
      `Current Daily Target: *${target}* each\n\n` +
      `Choose an option below or send commands like /add 200, /extra 500, /total, /help.`;

    await this.whatsapp.sendInteractiveList({
      toWaId: ctx.user.waId,
      headerText: 'Dosti Savings Menu',
      bodyText,
      buttonLabel: 'Open Menu',
      footerText: 'PKR • Asia/Karachi',
      sections: [
        {
          title: 'Save & Reports',
          rows: [
            { id: 'menu:add_daily', title: 'Add Daily Savings', description: 'Record today’s daily saving' },
            { id: 'menu:add_extra', title: 'Add Extra Savings', description: 'Add extra amount anytime' },
            { id: 'menu:today', title: "Today's Report", description: "View today's progress (PKT)" },
            { id: 'menu:my_savings', title: 'My Savings', description: 'Your individual totals & due' },
            { id: 'menu:combined', title: 'Combined Savings', description: 'Full joint savings summary' },
          ],
        },
        {
          title: 'Manage & Approvals',
          rows: [
            { id: 'menu:history', title: 'Payment History', description: 'Recent deposits & withdrawals' },
            { id: 'menu:target', title: 'Daily Target', description: 'View agreed daily target' },
            { id: 'menu:change_target', title: 'Change Daily Target', description: 'Propose new equal target' },
            { id: 'menu:pending', title: 'Pending Confirmations', description: 'Approve/reject requests' },
            { id: 'menu:more', title: 'Withdraw & Help', description: 'Withdraw, reminders, help' },
          ],
        },
      ],
    });
  }

  private async sendMoreMenu(ctx: MemberContext): Promise<void> {
    await this.whatsapp.sendInteractiveButtons({
      toWaId: ctx.user.waId,
      headerText: 'Withdraw & Help',
      bodyText:
        'Select an action below.\n\n' +
        '_Tip: Reply /adjust <TX-CODE> <AMOUNT> to request a correction without deleting confirmed history._',
      buttons: [
        { id: 'menu:withdraw', title: 'Withdraw Savings' },
        { id: 'menu:reminder', title: 'Reminders' },
        { id: 'menu:help', title: 'Help' },
      ],
    });
  }

  private async sendHelpMessage(ctx: MemberContext): Promise<void> {
    await this.whatsapp.sendText(
      ctx.user.waId,
      [
        '*Dosti Savings — Help & Commands*',
        '',
        '*English & Quick Commands:*',
        '/menu — Interactive main menu',
        '/add 200 — Add daily savings (or /add)',
        '/extra 500 — Add extra savings (or /extra)',
        '/today — Today’s report (PKT)',
        '/mybalance — Your individual savings',
        '/total — Combined all-time report',
        '/week — This week’s report',
        '/month — This month’s report',
        '/history — Recent transactions',
        '/target — View equal daily target',
        '/settarget 300 — Propose new target',
        '/pending — View pending approvals',
        '/withdraw 500 — Request withdrawal',
        '/adjust <TX-CODE> <AMOUNT> — Correction request',
        '/reminder 21:00 — Set daily reminder time',
        '/reminder off | on — Pause/resume reminders',
        '/cancel — Cancel current step',
        '',
        '*Roman Urdu Tips:*',
        '"200 jama", "extra 500", "aaj ki report", "mera hisab", "total report", "500 nikalna", "madad"',
        '',
        '_Note: All balances are calculated from partner-approved ledger entries. Dosti Savings does not automatically transfer money from JazzCash or Easypaisa._',
      ].join('\n')
    );
  }

  // ===========================================================================
  // Interactive Button / List Reply Router
  // ===========================================================================

  private async handleActionReply(ctx: MemberContext, replyId: string): Promise<boolean> {
    switch (replyId) {
      case 'menu:add_daily':
        await this.startDepositFlow(ctx, 'DAILY');
        return true;
      case 'menu:add_extra':
        await this.startDepositFlow(ctx, 'EXTRA');
        return true;
      case 'menu:today':
        await this.sendReport(ctx, 'TODAY');
        return true;
      case 'menu:my_savings':
        await this.sendMySavings(ctx);
        return true;
      case 'menu:combined':
        await this.sendCombinedMenuOrReport(ctx);
        return true;
      case 'menu:history':
        await this.sendHistory(ctx);
        return true;
      case 'menu:target':
        await this.sendTargetInfo(ctx);
        return true;
      case 'menu:change_target':
        await this.startTargetChangeFlow(ctx);
        return true;
      case 'menu:pending':
        await this.sendPendingConfirmations(ctx);
        return true;
      case 'menu:more':
        await this.sendMoreMenu(ctx);
        return true;
      case 'menu:withdraw':
        await this.startWithdrawalFlow(ctx);
        return true;
      case 'menu:reminder':
        await this.sendReminderStatus(ctx);
        return true;
      case 'menu:help':
        await this.sendHelpMessage(ctx);
        return true;
      case 'report:TODAY':
        await this.sendReport(ctx, 'TODAY');
        return true;
      case 'report:WEEK':
        await this.sendReport(ctx, 'WEEK');
        return true;
      case 'report:MONTH':
        await this.sendReport(ctx, 'MONTH');
        return true;
      case 'report:ALL_TIME':
        await this.sendReport(ctx, 'ALL_TIME');
        return true;
      case 'rem:on':
        await this.savings.updateMemberReminder(ctx, { isEnabled: true });
        await this.whatsapp.sendText(ctx.user.waId, 'Daily reminders enabled.');
        return true;
      case 'rem:off':
        await this.savings.updateMemberReminder(ctx, { isEnabled: false });
        await this.whatsapp.sendText(ctx.user.waId, 'Daily reminders paused. Reply /reminder on to enable again.');
        return true;
      case 'rem:change':
        await this.sessions.set(ctx.user.id, ctx.group.id, {
          flow: 'REMINDER_TIME',
          step: 'TIME',
          data: {},
        });
        await this.whatsapp.sendText(
          ctx.user.waId,
          'Enter your preferred daily reminder time in 24-hour PKT format (e.g. `21:00` for 9:00 PM, `09:30` for 9:30 AM):'
        );
        return true;
    }

    // Approval/rejection callbacks
    if (replyId.startsWith('dep:approve:') || replyId.startsWith('dep:reject:')) {
      const decision = replyId.startsWith('dep:approve:') ? 'APPROVED' : 'REJECTED';
      const id = replyId.split(':')[2];
      await this.processDepositDecision(ctx, id, decision);
      return true;
    }
    if (replyId.startsWith('wdr:approve:') || replyId.startsWith('wdr:reject:')) {
      const decision = replyId.startsWith('wdr:approve:') ? 'APPROVED' : 'REJECTED';
      const id = replyId.split(':')[2];
      await this.processWithdrawalDecision(ctx, id, decision);
      return true;
    }
    if (replyId.startsWith('tgt:approve:') || replyId.startsWith('tgt:reject:')) {
      const decision = replyId.startsWith('tgt:approve:') ? 'APPROVED' : 'REJECTED';
      const id = replyId.split(':')[2];
      await this.processTargetDecision(ctx, id, decision);
      return true;
    }

    return false;
  }

  // ===========================================================================
  // Command Router
  // ===========================================================================

  private async handleCommand(ctx: MemberContext, rawText: string): Promise<void> {
    const trimmed = rawText.trim();
    const lower = trimmed.toLowerCase();
    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const arg1 = parts[1];
    const arg2 = parts[2];

    if (['/start', '/menu', 'hi', 'hello', 'hey', 'salam', 'assalam', 'aoa', 'menu'].includes(lower)) {
      await this.sendMainMenu(ctx);
      return;
    }

    switch (cmd) {
      case '/add':
        await this.startDepositFlow(ctx, 'DAILY', arg1);
        return;
      case '/extra':
        await this.startDepositFlow(ctx, 'EXTRA', arg1);
        return;
      case '/today':
        await this.sendReport(ctx, 'TODAY');
        return;
      case '/week':
        await this.sendReport(ctx, 'WEEK');
        return;
      case '/month':
        await this.sendReport(ctx, 'MONTH');
        return;
      case '/mybalance':
      case '/mine':
      case '/my':
        await this.sendMySavings(ctx);
        return;
      case '/total':
      case '/combined':
      case '/report':
        await this.sendReport(ctx, 'ALL_TIME');
        return;
      case '/history':
        await this.sendHistory(ctx);
        return;
      case '/target':
        await this.sendTargetInfo(ctx);
        return;
      case '/settarget':
        await this.startTargetChangeFlow(ctx, arg1);
        return;
      case '/pending':
        await this.sendPendingConfirmations(ctx);
        return;
      case '/withdraw':
        await this.startWithdrawalFlow(ctx, arg1);
        return;
      case '/adjust':
        await this.startAdjustmentFlow(ctx, arg1, arg2);
        return;
      case '/reminder':
        await this.handleReminderCommand(ctx, arg1);
        return;
      case '/approve':
        if (!arg1) {
          await this.sendPendingConfirmations(ctx);
          return;
        }
        await this.decideByCode(ctx, arg1.toUpperCase(), 'APPROVED');
        return;
      case '/reject':
        if (!arg1) {
          await this.sendPendingConfirmations(ctx);
          return;
        }
        await this.decideByCode(ctx, arg1.toUpperCase(), 'REJECTED');
        return;
      case '/help':
        await this.sendHelpMessage(ctx);
        return;
      default:
        await this.sendMainMenu(ctx, `Unknown command "${cmd}".`);
    }
  }

  private async handleNaturalIntent(ctx: MemberContext, rawText: string): Promise<boolean> {
    const lower = rawText.trim().toLowerCase();

    if (/\b(madad|help|commands)\b/.test(lower)) {
      await this.sendHelpMessage(ctx);
      return true;
    }
    if (/\b(aaj|today)\b/.test(lower)) {
      await this.sendReport(ctx, 'TODAY');
      return true;
    }
    if (/\b(hafta|weekly|week)\b/.test(lower)) {
      await this.sendReport(ctx, 'WEEK');
      return true;
    }
    if (/\b(mahina|monthly|month)\b/.test(lower)) {
      await this.sendReport(ctx, 'MONTH');
      return true;
    }
    if (/\b(mera hisab|mera balance|my savings|my balance)\b/.test(lower)) {
      await this.sendMySavings(ctx);
      return true;
    }
    if (/\b(total|combined|kul hisab|poora report|hisaab|hisab)\b/.test(lower)) {
      await this.sendReport(ctx, 'ALL_TIME');
      return true;
    }
    if (/\b(history|transactions|records)\b/.test(lower)) {
      await this.sendHistory(ctx);
      return true;
    }
    if (/\b(pending|confirmations|approvals|manzoori)\b/.test(lower)) {
      await this.sendPendingConfirmations(ctx);
      return true;
    }
    if (/\b(target|rozana)\b/.test(lower)) {
      await this.sendTargetInfo(ctx);
      return true;
    }

    // e.g. "extra 500", "500 extra"
    const extraMatch = lower.match(/(?:extra\s+(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s+extra)/);
    if (extraMatch) {
      await this.startDepositFlow(ctx, 'EXTRA', extraMatch[1] ?? extraMatch[2]);
      return true;
    }

    // e.g. "200 jama", "jama 200", "add 200", "save 200"
    const addMatch = lower.match(
      /(?:(?:jama|add|save|deposit)\s+(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s+(?:jama|add|save|deposit))/
    );
    if (addMatch) {
      await this.startDepositFlow(ctx, 'DAILY', addMatch[1] ?? addMatch[2]);
      return true;
    }

    // e.g. "500 nikalna", "withdraw 500"
    const withdrawMatch = lower.match(
      /(?:(?:withdraw|nikalna|nikal)\s+(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s+(?:withdraw|nikalna|nikal))/
    );
    if (withdrawMatch) {
      await this.startWithdrawalFlow(ctx, withdrawMatch[1] ?? withdrawMatch[2]);
      return true;
    }

    return false;
  }

  // ===========================================================================
  // Reports & History
  // ===========================================================================

  private async sendCombinedMenuOrReport(ctx: MemberContext): Promise<void> {
    await this.sendReport(ctx, 'ALL_TIME');
    await this.whatsapp.sendInteractiveButtons({
      toWaId: ctx.user.waId,
      bodyText: 'Want another timeframe?',
      buttons: [
        { id: 'report:TODAY', title: 'Today' },
        { id: 'report:WEEK', title: 'This Week' },
        { id: 'report:MONTH', title: 'This Month' },
      ],
    });
  }

  private async sendReport(ctx: MemberContext, period: ReportPeriod): Promise<void> {
    const report = await this.savings.getGroupReport(ctx.group.id, period);
    const todayReport =
      period === 'ALL_TIME' ? await this.savings.getGroupReport(ctx.group.id, 'TODAY') : report;

    const todaySnapshot =
      period === 'ALL_TIME' || period === 'TODAY'
        ? {
            combinedConfirmedTodayPaisa: todayReport.combinedDailyConfirmedPaisa,
            combinedRemainingTodayPaisa: todayReport.periodRemainingTargetPaisa,
          }
        : undefined;

    await this.whatsapp.sendText(ctx.user.waId, formatCombinedReportMessage(report, todaySnapshot));
  }

  private async sendMySavings(ctx: MemberContext): Promise<void> {
    const [allTime, today] = await Promise.all([
      this.savings.getGroupReport(ctx.group.id, 'ALL_TIME'),
      this.savings.getGroupReport(ctx.group.id, 'TODAY'),
    ]);

    const myAll = allTime.members.find((m) => m.memberId === ctx.member.id);
    const myToday = today.members.find((m) => m.memberId === ctx.member.id);
    if (!myAll || !myToday) {
      await this.whatsapp.sendText(ctx.user.waId, 'Unable to load your savings summary.');
      return;
    }

    await this.whatsapp.sendText(
      ctx.user.waId,
      formatPersonalReportMessage(
        myAll,
        allTime.dailyTargetPerMemberPaisa,
        myToday.dailyConfirmedPaisa,
        myAll.netConfirmedPaisa
      )
    );
  }

  private async sendHistory(ctx: MemberContext): Promise<void> {
    const entries = await this.savings.getRecentHistory(ctx.group.id, 10);
    if (entries.length === 0) {
      await this.whatsapp.sendText(
        ctx.user.waId,
        'No transactions recorded yet. Reply /add to record your first saving!'
      );
      return;
    }

    const lines: string[] = ['*RECENT PAYMENT HISTORY*', ''];
    for (const item of entries) {
      const sign = item.kind.includes('WITHDRAWAL') ? '-' : '+';
      const label =
        item.kind === 'ADJ_DEPOSIT'
          ? 'Adj. Deposit'
          : item.kind === 'ADJ_WITHDRAWAL'
            ? 'Adj. Withdrawal'
            : item.kind === 'WITHDRAWAL'
              ? 'Withdrawal'
              : item.contributionType === 'DAILY'
                ? 'Daily'
                : 'Extra';
      const receiptTag = item.hasReceipt ? ' 📎' : '';
      lines.push(
        `• *${sign}${formatPkr(item.amountPaisa)}* (${label})${receiptTag}\n` +
          `  ${item.memberName} • ${formatPaymentMethod(item.paymentMethod)} • *${item.status}*\n` +
          `  ID: \`${item.code}\` • ${formatKarachiDateTime(item.createdAt)}`
      );
    }

    await this.whatsapp.sendText(ctx.user.waId, lines.join('\n'));
  }

  private async sendTargetInfo(ctx: MemberContext): Promise<void> {
    const targetPaisa = ctx.group.settings ? toPaisa(ctx.group.settings.dailyTargetAmount) : 0n;
    const combinedPaisa = targetPaisa * 2n;
    const today = await this.savings.getGroupReport(ctx.group.id, 'TODAY');

    const lines = [
      '*DAILY SAVINGS TARGET*',
      '',
      `Per Member (Equal): *${formatPkr(targetPaisa)}*`,
      `Combined Daily Target: *${formatPkr(combinedPaisa)}*`,
      '',
    ];

    for (const m of today.members) {
      const remaining = clampZero(targetPaisa - m.dailyConfirmedPaisa);
      lines.push(
        `• ${m.displayName}: ${formatPkr(m.dailyConfirmedPaisa)} paid today` +
          (remaining > 0n ? ` (${formatPkr(remaining)} remaining)` : ' (Completed!)')
      );
    }

    await this.whatsapp.sendInteractiveButtons({
      toWaId: ctx.user.waId,
      bodyText: lines.join('\n'),
      buttons: [
        { id: 'menu:add_daily', title: 'Add Daily Savings' },
        { id: 'menu:change_target', title: 'Change Target' },
      ],
    });
  }

  // ===========================================================================
  // Multi-Step Flows (Persisted in PostgreSQL conversation_sessions)
  // ===========================================================================

  private async startDepositFlow(
    ctx: MemberContext,
    contributionType: 'DAILY' | 'EXTRA',
    initialAmountArg?: string
  ): Promise<void> {
    const flow = contributionType === 'DAILY' ? 'ADD_DAILY' : 'ADD_EXTRA';

    if (initialAmountArg) {
      const paisa = parseUserAmountPkr(initialAmountArg);
      if (!paisa) {
        await this.whatsapp.sendText(ctx.user.waId, 'Invalid amount. Example: `/add 200` or `/extra 500`.');
        return;
      }
      await this.sessions.set(ctx.user.id, ctx.group.id, {
        flow,
        step: 'METHOD',
        data: { amountPaisa: paisa.toString(), contributionType },
      });
      await this.promptPaymentMethod(ctx, contributionType, paisa);
      return;
    }

    await this.sessions.set(ctx.user.id, ctx.group.id, {
      flow,
      step: 'AMOUNT',
      data: { contributionType },
    });

    const targetHint =
      contributionType === 'DAILY' && ctx.group.settings
        ? ` (current daily target: ${formatPkr(ctx.group.settings.dailyTargetAmount)})`
        : '';

    await this.whatsapp.sendText(
      ctx.user.waId,
      `How much *${formatContributionType(contributionType)}* in PKR would you like to record${targetHint}?\n\nExample: \`200\` or \`500\`\nReply /cancel anytime to stop.`
    );
  }

  private async promptPaymentMethod(
    ctx: MemberContext,
    contributionType: 'DAILY' | 'EXTRA',
    amountPaisa: bigint
  ): Promise<void> {
    await this.whatsapp.sendInteractiveButtons({
      toWaId: ctx.user.waId,
      headerText: 'Select Payment Method',
      bodyText:
        `Recording *${formatPkr(amountPaisa)}* as *${formatContributionType(contributionType)}*.\n\n` +
        `Which payment method did you use?\n` +
        `_Note: This records your deposit as Pending until your friend approves._`,
      buttons: [
        { id: 'pay:JAZZCASH', title: 'JazzCash' },
        { id: 'pay:EASYPAISA', title: 'Easypaisa' },
        { id: 'pay:OTHER', title: 'Other' },
      ],
    });
  }

  private async startTargetChangeFlow(ctx: MemberContext, initialAmountArg?: string): Promise<void> {
    if (initialAmountArg) {
      const paisa = parseUserAmountPkr(initialAmountArg);
      if (!paisa) {
        await this.whatsapp.sendText(ctx.user.waId, 'Invalid target amount. Example: `/settarget 300`.');
        return;
      }
      await this.submitTargetChangeProposal(ctx, paisa);
      return;
    }

    const current = ctx.group.settings ? formatPkr(ctx.group.settings.dailyTargetAmount) : 'Rs. 200';
    await this.sessions.set(ctx.user.id, ctx.group.id, {
      flow: 'SET_TARGET',
      step: 'AMOUNT',
      data: {},
    });

    await this.whatsapp.sendText(
      ctx.user.waId,
      `Current equal daily target: *${current}* per member.\n\nEnter the new daily target amount in PKR (both friends must approve before it changes):`
    );
  }

  private async startWithdrawalFlow(ctx: MemberContext, initialAmountArg?: string): Promise<void> {
    const report = await this.savings.getGroupReport(ctx.group.id, 'ALL_TIME');
    if (initialAmountArg) {
      const paisa = parseUserAmountPkr(initialAmountArg);
      if (!paisa) {
        await this.whatsapp.sendText(ctx.user.waId, 'Invalid withdrawal amount. Example: `/withdraw 500`.');
        return;
      }
      await this.sessions.set(ctx.user.id, ctx.group.id, {
        flow: 'WITHDRAW',
        step: 'METHOD',
        data: { amountPaisa: paisa.toString() },
      });
      await this.whatsapp.sendInteractiveButtons({
        toWaId: ctx.user.waId,
        headerText: 'Withdrawal Method',
        bodyText: `Withdrawal request: *${formatPkr(paisa)}*.\nAvailable balance: ${formatPkr(report.combinedNetConfirmedPaisa)}.\n\nSelect wallet/method:`,
        buttons: [
          { id: 'pay:JAZZCASH', title: 'JazzCash' },
          { id: 'pay:EASYPAISA', title: 'Easypaisa' },
          { id: 'pay:OTHER', title: 'Other' },
        ],
      });
      return;
    }

    await this.sessions.set(ctx.user.id, ctx.group.id, {
      flow: 'WITHDRAW',
      step: 'AMOUNT',
      data: {},
    });
    await this.whatsapp.sendText(
      ctx.user.waId,
      `Available combined confirmed balance: *${formatPkr(report.combinedNetConfirmedPaisa)}*.\n\n` +
        `How much PKR do you want to request to withdraw? (Requires both friends' approval.)\n` +
        `_Note: Ledger record only — does not transfer money automatically._`
    );
  }

  private async startAdjustmentFlow(
    ctx: MemberContext,
    txCodeArg?: string,
    amountArg?: string
  ): Promise<void> {
    if (!txCodeArg || !amountArg) {
      await this.whatsapp.sendText(
        ctx.user.waId,
        'To request a correction without deleting confirmed history, send:\n`/adjust <TX-CODE> <AMOUNT>`\n\nExample: `/adjust DS-DEP-ABC123 200`\n(Your friend must approve the adjustment entry.)'
      );
      return;
    }

    const original = await this.savings.findDepositByCode(ctx.group.id, txCodeArg);
    if (!original) {
      await this.whatsapp.sendText(ctx.user.waId, `Transaction \`${txCodeArg.toUpperCase()}\` not found.`);
      return;
    }

    const paisa = parseUserAmountPkr(amountArg);
    if (!paisa) {
      await this.whatsapp.sendText(ctx.user.waId, 'Invalid adjustment amount.');
      return;
    }

    try {
      const withdrawal = await this.savings.createWithdrawalRequest(ctx, {
        amountPaisa: paisa,
        paymentMethod: original.paymentMethod,
        entryKind: 'ADJUSTMENT',
        originalTransactionCode: original.transactionCode,
        reason: `Adjustment reversal referencing ${original.transactionCode}`,
      });

      await this.whatsapp.sendText(
        ctx.user.waId,
        `Adjustment request \`${withdrawal.transactionCode}\` submitted for *${formatPkr(paisa)}* referencing \`${original.transactionCode}\`.\nWaiting for ${ctx.partner?.user.displayName ?? 'your friend'}'s approval.`
      );
      if (ctx.partner) {
        await this.whatsapp.sendInteractiveButtons({
          toWaId: ctx.partner.user.waId,
          headerText: 'Adjustment Request',
          bodyText:
            `${ctx.user.displayName} requested a ledger adjustment of *-${formatPkr(paisa)}*\n` +
            `Original TX: \`${original.transactionCode}\`\n` +
            `Ref: \`${withdrawal.transactionCode}\`\n\nPlease review and approve or reject.`,
          buttons: [
            { id: `wdr:approve:${withdrawal.id}`, title: 'Approve' },
            { id: `wdr:reject:${withdrawal.id}`, title: 'Reject' },
          ],
        });
      }
    } catch (err) {
      await this.whatsapp.sendText(
        ctx.user.waId,
        err instanceof SavingsError ? err.message : 'Unable to create adjustment request.'
      );
    }
  }

  private async continueSession(
    ctx: MemberContext,
    session: ActiveSession,
    message: ParsedInboundMessage,
    webhookEventId: string
  ): Promise<void> {
    const text = message.text ? sanitizeUserText(message.text, 300) : '';
    const replyId = message.replyId?.trim();

    if (session.flow === 'REMINDER_TIME') {
      if (!isValidTimeHHMM(text)) {
        await this.whatsapp.sendText(
          ctx.user.waId,
          'Please enter a valid 24-hour time like `21:00` or `08:30`, or reply /cancel.'
        );
        return;
      }
      await this.savings.updateMemberReminder(ctx, { reminderTime: text, isEnabled: true });
      await this.sessions.clear(ctx.user.id, ctx.group.id);
      await this.whatsapp.sendText(
        ctx.user.waId,
        `Daily reminder time updated to *${text} PKT* (Asia/Karachi).`
      );
      return;
    }

    if (session.flow === 'SET_TARGET' && session.step === 'AMOUNT') {
      const paisa = parseUserAmountPkr(text);
      if (!paisa) {
        await this.whatsapp.sendText(ctx.user.waId, 'Please enter a valid positive amount in PKR (e.g. `300`).');
        return;
      }
      await this.sessions.clear(ctx.user.id, ctx.group.id);
      await this.submitTargetChangeProposal(ctx, paisa);
      return;
    }

    if (session.flow === 'ADD_DAILY' || session.flow === 'ADD_EXTRA') {
      await this.continueDepositSession(ctx, session, message, text, replyId, webhookEventId);
      return;
    }

    if (session.flow === 'WITHDRAW') {
      await this.continueWithdrawalSession(ctx, session, text, replyId);
      return;
    }

    await this.sessions.clear(ctx.user.id, ctx.group.id);
    await this.sendMainMenu(ctx);
  }

  private async continueDepositSession(
    ctx: MemberContext,
    session: ActiveSession,
    message: ParsedInboundMessage,
    text: string,
    replyId: string | undefined,
    webhookEventId: string
  ): Promise<void> {
    const data = { ...session.data };
    const contributionType = (data.contributionType as 'DAILY' | 'EXTRA') ?? 'DAILY';

    if (session.step === 'AMOUNT') {
      const paisa = parseUserAmountPkr(text);
      if (!paisa) {
        await this.whatsapp.sendText(ctx.user.waId, 'Please enter a valid PKR amount (e.g. `200` or `1000`).');
        return;
      }
      data.amountPaisa = paisa.toString();
      await this.sessions.set(ctx.user.id, ctx.group.id, {
        flow: session.flow,
        step: 'METHOD',
        data,
      });
      await this.promptPaymentMethod(ctx, contributionType, paisa);
      return;
    }

    if (session.step === 'METHOD') {
      let method: PaymentMethod | null = null;
      if (replyId === 'pay:JAZZCASH') method = 'JAZZCASH';
      else if (replyId === 'pay:EASYPAISA') method = 'EASYPAISA';
      else if (replyId === 'pay:OTHER') method = 'OTHER';
      else method = parsePaymentMethod(text);

      if (!method) {
        await this.whatsapp.sendText(ctx.user.waId, 'Please choose 1 (JazzCash), 2 (Easypaisa), or 3 (Other).');
        return;
      }

      data.paymentMethod = method;
      await this.sessions.set(ctx.user.id, ctx.group.id, {
        flow: session.flow,
        step: 'REFERENCE',
        data,
      });
      await this.whatsapp.sendInteractiveButtons({
        toWaId: ctx.user.waId,
        bodyText:
          `Payment method: *${formatPaymentMethod(method)}*.\n\n` +
          `Send the transaction reference / TID (optional), or tap Skip:`,
        buttons: [
          { id: 'dep:skip_ref', title: 'Skip' },
          { id: 'flow:cancel', title: 'Cancel' },
        ],
      });
      return;
    }

    if (session.step === 'REFERENCE') {
      if (replyId === 'dep:skip_ref' || parseSkipKeyword(text)) {
        data.transactionReference = undefined;
      } else if (text.length > 0) {
        data.transactionReference = sanitizeUserText(text, 120);
      } else {
        await this.whatsapp.sendText(ctx.user.waId, 'Send a transaction reference text or tap Skip.');
        return;
      }

      await this.sessions.set(ctx.user.id, ctx.group.id, {
        flow: session.flow,
        step: 'RECEIPT',
        data,
      });
      await this.whatsapp.sendInteractiveButtons({
        toWaId: ctx.user.waId,
        bodyText:
          'Send a *receipt screenshot image* now (optional, stored privately), or tap Skip to continue:',
        buttons: [
          { id: 'dep:skip_receipt', title: 'Skip' },
          { id: 'flow:cancel', title: 'Cancel' },
        ],
      });
      return;
    }

    if (session.step === 'RECEIPT') {
      if (message.type === 'image' && message.mediaId) {
        if (!this.storage.enabled) {
          await this.whatsapp.sendText(
            ctx.user.waId,
            'Private receipt storage is not configured on the server yet. Saving deposit without receipt attachment.'
          );
        } else {
          try {
            const media = await this.whatsapp.downloadMedia(message.mediaId);
            const stored = await this.storage.uploadReceipt({
              groupId: ctx.group.id,
              memberId: ctx.member.id,
              buffer: media.buffer,
              declaredMimeType: media.mimeType,
            });
            data.receiptStorageKey = stored.storageKey;
            data.receiptMimeType = stored.mimeType;
          } catch (err) {
            await this.whatsapp.sendText(
              ctx.user.waId,
              `Could not store receipt (${err instanceof Error ? err.message : 'upload failed'}). You can send another JPEG/PNG/WEBP image or tap Skip.`
            );
            return;
          }
        }
      } else if (replyId !== 'dep:skip_receipt' && !parseSkipKeyword(text)) {
        await this.whatsapp.sendText(
          ctx.user.waId,
          'Please send a receipt image (JPEG/PNG/WEBP) or tap Skip.'
        );
        return;
      }

      await this.sessions.set(ctx.user.id, ctx.group.id, {
        flow: session.flow,
        step: 'CONFIRM',
        data,
      });

      const amountPaisa = BigInt(data.amountPaisa as string);
      const method = data.paymentMethod as PaymentMethod;
      const ref = (data.transactionReference as string | undefined) ?? 'None';
      const hasReceipt = Boolean(data.receiptStorageKey);

      await this.whatsapp.sendInteractiveButtons({
        toWaId: ctx.user.waId,
        headerText: 'Confirm Deposit Entry',
        bodyText:
          `Amount: *${formatPkr(amountPaisa)}*\n` +
          `Category: *${formatContributionType(contributionType)}*\n` +
          `Method: *${formatPaymentMethod(method)}*\n` +
          `Reference: ${ref}\n` +
          `Receipt: ${hasReceipt ? 'Attached (private)' : 'None'}\n\n` +
          `Status will be *PENDING* until ${ctx.partner?.user.displayName ?? 'your friend'} approves it.`,
        buttons: [
          { id: 'dep:submit', title: 'Submit Deposit' },
          { id: 'flow:cancel', title: 'Cancel' },
        ],
      });
      return;
    }

    if (session.step === 'CONFIRM') {
      if (replyId === 'dep:submit' || parseAffirmative(text)) {
        const amountPaisa = BigInt(data.amountPaisa as string);
        const method = data.paymentMethod as PaymentMethod;
        const deposit = await this.savings.createPendingDeposit(ctx, {
          amountPaisa,
          paymentMethod: method,
          contributionType,
          transactionReference: data.transactionReference as string | undefined,
          receiptStorageKey: data.receiptStorageKey as string | undefined,
          receiptMimeType: data.receiptMimeType as string | undefined,
          webhookEventId,
        });
        await this.sessions.clear(ctx.user.id, ctx.group.id);

        await this.whatsapp.sendText(
          ctx.user.waId,
          `Deposit submitted as *PENDING*!\n` +
            `TX ID: \`${deposit.transactionCode}\`\n` +
            `Amount: ${formatPkr(amountPaisa)} (${formatContributionType(contributionType)})\n\n` +
            `It will be added to confirmed savings once *${ctx.partner?.user.displayName ?? 'your friend'}* approves it.`
        );

        if (ctx.partner) {
          let receiptLine = 'Receipt: None';
          if (deposit.receiptStorageKey) {
            const signedUrl = await this.storage
              .createSignedViewUrl(deposit.receiptStorageKey)
              .catch(() => null);
            receiptLine = signedUrl
              ? `Receipt (private link, expires soon): ${signedUrl}`
              : 'Receipt: Attached privately';
          }

          await this.whatsapp.sendInteractiveButtons({
            toWaId: ctx.partner.user.waId,
            headerText: 'Approval Needed',
            bodyText:
              `*${ctx.user.displayName}* submitted a deposit:\n\n` +
              `TX ID: \`${deposit.transactionCode}\`\n` +
              `Amount: *${formatPkr(amountPaisa)}*\n` +
              `Category: ${formatContributionType(contributionType)}\n` +
              `Method: ${formatPaymentMethod(method)}\n` +
              `Ref: ${deposit.transactionReference ?? 'None'}\n` +
              `${receiptLine}\n\n` +
              `Please confirm whether this deposit should be added to confirmed savings.`,
            buttons: [
              { id: `dep:approve:${deposit.id}`, title: 'Approve' },
              { id: `dep:reject:${deposit.id}`, title: 'Reject' },
            ],
          });
        }
        return;
      }

      if (parseNegative(text)) {
        await this.sessions.clear(ctx.user.id, ctx.group.id);
        await this.whatsapp.sendText(ctx.user.waId, 'Deposit cancelled.');
        return;
      }

      await this.whatsapp.sendText(ctx.user.waId, 'Tap "Submit Deposit" to save or "Cancel" to discard.');
    }
  }

  private async continueWithdrawalSession(
    ctx: MemberContext,
    session: ActiveSession,
    text: string,
    replyId: string | undefined
  ): Promise<void> {
    const data = { ...session.data };

    if (session.step === 'AMOUNT') {
      const paisa = parseUserAmountPkr(text);
      if (!paisa) {
        await this.whatsapp.sendText(ctx.user.waId, 'Please enter a valid positive PKR amount.');
        return;
      }
      data.amountPaisa = paisa.toString();
      await this.sessions.set(ctx.user.id, ctx.group.id, {
        flow: 'WITHDRAW',
        step: 'METHOD',
        data,
      });
      await this.whatsapp.sendInteractiveButtons({
        toWaId: ctx.user.waId,
        headerText: 'Withdrawal Method',
        bodyText: `Requesting withdrawal of *${formatPkr(paisa)}*.\nSelect method:`,
        buttons: [
          { id: 'pay:JAZZCASH', title: 'JazzCash' },
          { id: 'pay:EASYPAISA', title: 'Easypaisa' },
          { id: 'pay:OTHER', title: 'Other' },
        ],
      });
      return;
    }

    if (session.step === 'METHOD') {
      let method: PaymentMethod | null = null;
      if (replyId === 'pay:JAZZCASH') method = 'JAZZCASH';
      else if (replyId === 'pay:EASYPAISA') method = 'EASYPAISA';
      else if (replyId === 'pay:OTHER') method = 'OTHER';
      else method = parsePaymentMethod(text);

      if (!method) {
        await this.whatsapp.sendText(ctx.user.waId, 'Please choose JazzCash, Easypaisa, or Other.');
        return;
      }
      data.paymentMethod = method;
      await this.sessions.set(ctx.user.id, ctx.group.id, {
        flow: 'WITHDRAW',
        step: 'REASON',
        data,
      });
      await this.whatsapp.sendInteractiveButtons({
        toWaId: ctx.user.waId,
        bodyText: 'Enter a short reason for this withdrawal (or tap Skip):',
        buttons: [
          { id: 'wdr:skip_reason', title: 'Skip' },
          { id: 'flow:cancel', title: 'Cancel' },
        ],
      });
      return;
    }

    if (session.step === 'REASON') {
      const reason =
        replyId === 'wdr:skip_reason' || parseSkipKeyword(text)
          ? undefined
          : sanitizeUserText(text, 300);

      await this.sessions.clear(ctx.user.id, ctx.group.id);
      const amountPaisa = BigInt(data.amountPaisa as string);
      const method = data.paymentMethod as PaymentMethod;

      try {
        const withdrawal = await this.savings.createWithdrawalRequest(ctx, {
          amountPaisa,
          paymentMethod: method,
          reason,
        });

        await this.whatsapp.sendText(
          ctx.user.waId,
          `Withdrawal request \`${withdrawal.transactionCode}\` created for *${formatPkr(amountPaisa)}*.\nWaiting for *${ctx.partner?.user.displayName ?? 'your friend'}* to approve.\n_Both members must approve before balance updates._`
        );

        if (ctx.partner) {
          await this.whatsapp.sendInteractiveButtons({
            toWaId: ctx.partner.user.waId,
            headerText: 'Withdrawal Approval',
            bodyText:
              `*${ctx.user.displayName}* requested a withdrawal:\n\n` +
              `TX ID: \`${withdrawal.transactionCode}\`\n` +
              `Amount: *${formatPkr(amountPaisa)}*\n` +
              `Method: ${formatPaymentMethod(method)}\n` +
              `Reason: ${reason ?? 'None'}\n\n` +
              `Approve or reject this ledger withdrawal?`,
            buttons: [
              { id: `wdr:approve:${withdrawal.id}`, title: 'Approve' },
              { id: `wdr:reject:${withdrawal.id}`, title: 'Reject' },
            ],
          });
        }
      } catch (err) {
        await this.whatsapp.sendText(
          ctx.user.waId,
          err instanceof SavingsError ? err.message : 'Could not submit withdrawal request.'
        );
      }
    }
  }

  // ===========================================================================
  // Target Change & Approvals
  // ===========================================================================

  private async submitTargetChangeProposal(ctx: MemberContext, newTargetPaisa: bigint): Promise<void> {
    try {
      const request = await this.savings.proposeDailyTargetChange(ctx, newTargetPaisa);
      await this.whatsapp.sendText(
        ctx.user.waId,
        `Proposed new equal daily target: *${formatPkr(newTargetPaisa)}* per member (combined ${formatPkr(newTargetPaisa * 2n)}).\n` +
          `Request ID: \`${request.requestCode}\`\n` +
          `Waiting for *${ctx.partner?.user.displayName ?? 'your friend'}* to approve.`
      );

      if (ctx.partner) {
        await this.whatsapp.sendInteractiveButtons({
          toWaId: ctx.partner.user.waId,
          headerText: 'Daily Target Proposal',
          bodyText:
            `*${ctx.user.displayName}* wants to change the shared equal daily target:\n\n` +
            `From: ${formatPkr(request.previousAmount)} / day each\n` +
            `To: *${formatPkr(newTargetPaisa)}* / day each\n` +
            `Combined Daily Target: ${formatPkr(newTargetPaisa * 2n)}\n` +
            `Ref: \`${request.requestCode}\``,
          buttons: [
            { id: `tgt:approve:${request.id}`, title: 'Approve' },
            { id: `tgt:reject:${request.id}`, title: 'Reject' },
          ],
        });
      }
    } catch (err) {
      await this.whatsapp.sendText(
        ctx.user.waId,
        err instanceof SavingsError ? err.message : 'Could not propose daily target change.'
      );
    }
  }

  private async sendPendingConfirmations(ctx: MemberContext): Promise<void> {
    const pending = await this.savings.getPendingItems(ctx.group.id);
    const total = pending.deposits.length + pending.withdrawals.length + pending.targetChanges.length;

    if (total === 0) {
      await this.whatsapp.sendText(ctx.user.waId, 'No pending confirmations right now!');
      return;
    }

    const lines: string[] = [`*PENDING CONFIRMATIONS (${total})*`, ''];
    for (const d of pending.deposits) {
      lines.push(
        `• Deposit \`${d.transactionCode}\`: *${formatPkr(d.amount)}* (${formatContributionType(d.contributionType)}, ${formatPaymentMethod(d.paymentMethod)}) by ${d.member.user.displayName}` +
          (d.memberId !== ctx.member.id ? `\n  Reply \`/approve ${d.transactionCode}\` or \`/reject ${d.transactionCode}\`` : ' _(awaiting friend)_')
      );
    }
    for (const w of pending.withdrawals) {
      lines.push(
        `• Withdrawal \`${w.transactionCode}\`: *-${formatPkr(w.amount)}* by ${w.requestedByMember.user.displayName}` +
          (w.requestedByMemberId !== ctx.member.id
            ? `\n  Reply \`/approve ${w.transactionCode}\` or \`/reject ${w.transactionCode}\``
            : ' _(awaiting friend)_')
      );
    }
    for (const t of pending.targetChanges) {
      lines.push(
        `• Target Change \`${t.requestCode}\`: ${formatPkr(t.previousAmount)} → *${formatPkr(t.proposedAmount)}* by ${t.proposedByMember.user.displayName}` +
          (t.proposedByMemberId !== ctx.member.id
            ? `\n  Reply \`/approve ${t.requestCode}\` or \`/reject ${t.requestCode}\``
            : ' _(awaiting friend)_')
      );
    }

    await this.whatsapp.sendText(ctx.user.waId, lines.join('\n'));
  }

  private async decideByCode(
    ctx: MemberContext,
    code: string,
    decision: 'APPROVED' | 'REJECTED'
  ): Promise<void> {
    if (code.startsWith('DS-DEP-')) {
      await this.processDepositDecision(ctx, code, decision);
    } else if (code.startsWith('DS-WDR-')) {
      await this.processWithdrawalDecision(ctx, code, decision);
    } else if (code.startsWith('DS-TGT-')) {
      await this.processTargetDecision(ctx, code, decision);
    } else if (code.startsWith('DS-ADJ-')) {
      await this.processWithdrawalDecision(ctx, code, decision);
    } else {
      await this.whatsapp.sendText(ctx.user.waId, `Unrecognized reference code \`${code}\`.`);
    }
  }

  private async processDepositDecision(
    ctx: MemberContext,
    idOrCode: string,
    decision: 'APPROVED' | 'REJECTED'
  ): Promise<void> {
    try {
      const result = await this.savings.decideDeposit(ctx, idOrCode, decision);
      const statusWord = decision === 'APPROVED' ? 'APPROVED ✅' : 'REJECTED ❌';

      await this.whatsapp.sendText(
        ctx.user.waId,
        `Deposit \`${result.deposit.transactionCode}\` (*${formatPkr(result.deposit.amount)}* by ${result.submitterName}) marked *${statusWord}*.`
      );
      await this.whatsapp
        .sendText(
          result.submitterWaId,
          `Your deposit \`${result.deposit.transactionCode}\` (*${formatPkr(result.deposit.amount)}*) was *${statusWord}* by ${ctx.user.displayName}.`
        )
        .catch(() => {});
    } catch (err) {
      await this.whatsapp.sendText(
        ctx.user.waId,
        err instanceof SavingsError ? err.message : 'Unable to process deposit approval.'
      );
    }
  }

  private async processWithdrawalDecision(
    ctx: MemberContext,
    idOrCode: string,
    decision: 'APPROVED' | 'REJECTED'
  ): Promise<void> {
    try {
      const result = await this.savings.decideWithdrawal(ctx, idOrCode, decision);
      const statusWord = decision === 'APPROVED' ? 'APPROVED ✅' : 'REJECTED ❌';

      await this.whatsapp.sendText(
        ctx.user.waId,
        `Withdrawal \`${result.withdrawal.transactionCode}\` (*${formatPkr(result.withdrawal.amount)}*) marked *${statusWord}*.`
      );
      await this.whatsapp
        .sendText(
          result.requesterWaId,
          `Your withdrawal request \`${result.withdrawal.transactionCode}\` (*${formatPkr(result.withdrawal.amount)}*) was *${statusWord}* by ${ctx.user.displayName}.`
        )
        .catch(() => {});
    } catch (err) {
      await this.whatsapp.sendText(
        ctx.user.waId,
        err instanceof SavingsError ? err.message : 'Unable to process withdrawal approval.'
      );
    }
  }

  private async processTargetDecision(
    ctx: MemberContext,
    idOrCode: string,
    decision: 'APPROVED' | 'REJECTED'
  ): Promise<void> {
    try {
      const result = await this.savings.decideTargetChange(ctx, idOrCode, decision);
      const statusWord = decision === 'APPROVED' ? 'APPROVED ✅' : 'REJECTED ❌';
      const detail =
        decision === 'APPROVED'
          ? `New equal daily target: *${formatPkr(result.request.proposedAmount)}* per member.`
          : `Daily target stays at ${formatPkr(result.request.previousAmount)}.`;

      await this.whatsapp.sendText(
        ctx.user.waId,
        `Target change \`${result.request.requestCode}\` *${statusWord}*.\n${detail}`
      );
      await this.whatsapp
        .sendText(
          result.proposerWaId,
          `${ctx.user.displayName} ${decision === 'APPROVED' ? 'approved' : 'rejected'} your daily target change \`${result.request.requestCode}\`.\n${detail}`
        )
        .catch(() => {});
    } catch (err) {
      await this.whatsapp.sendText(
        ctx.user.waId,
        err instanceof SavingsError ? err.message : 'Unable to process target change approval.'
      );
    }
  }

  // ===========================================================================
  // Reminder Settings
  // ===========================================================================

  private async sendReminderStatus(ctx: MemberContext): Promise<void> {
    const reminder = await this.savings.getMemberReminder(ctx.group.id, ctx.member.id);
    const enabled = reminder?.isEnabled ?? true;
    const time = reminder?.reminderTime ?? ctx.group.settings?.defaultReminderTime ?? '21:00';

    await this.whatsapp.sendInteractiveButtons({
      toWaId: ctx.user.waId,
      headerText: 'Daily Reminders',
      bodyText:
        `Status: *${enabled ? 'Enabled' : 'Paused'}*\n` +
        `Time: *${time} PKT* (Asia/Karachi)\n\n` +
        `You only get reminded if your daily target is still incomplete.`,
      buttons: [
        { id: 'rem:change', title: 'Change Time' },
        { id: enabled ? 'rem:off' : 'rem:on', title: enabled ? 'Pause' : 'Enable' },
      ],
    });
  }

  private async handleReminderCommand(ctx: MemberContext, arg?: string): Promise<void> {
    if (!arg) {
      await this.sendReminderStatus(ctx);
      return;
    }

    const lower = arg.toLowerCase();
    if (lower === 'off' || lower === 'pause' || lower === 'disable') {
      await this.savings.updateMemberReminder(ctx, { isEnabled: false });
      await this.whatsapp.sendText(ctx.user.waId, 'Daily reminders paused.');
      return;
    }
    if (lower === 'on' || lower === 'enable' || lower === 'resume') {
      await this.savings.updateMemberReminder(ctx, { isEnabled: true });
      await this.whatsapp.sendText(ctx.user.waId, 'Daily reminders enabled.');
      return;
    }
    if (isValidTimeHHMM(arg)) {
      await this.savings.updateMemberReminder(ctx, { reminderTime: arg, isEnabled: true });
      await this.whatsapp.sendText(ctx.user.waId, `Daily reminder updated to *${arg} PKT*.`);
      return;
    }

    await this.whatsapp.sendText(
      ctx.user.waId,
      'Usage: `/reminder`, `/reminder 21:00`, `/reminder on`, or `/reminder off`.'
    );
  }
}

