import { describe, expect, it } from 'vitest';
import {
  evaluateReminderDecision,
  formatReminderMessage,
} from '../../src/services/reminder.service';
import { toPaisa } from '../../src/utils/money';
import {
  getDayRangeUtc,
  getKarachiDateKey,
  getKarachiTimeHHMM,
  getMonthRangeUtc,
  getWeekRangeUtc,
  isWithin24HourWindow,
} from '../../src/utils/time';

describe('Asia/Karachi timezone and reminder logic', () => {
  it('computes PKT date rollover accurately (UTC 19:30 == PKT next day 00:30)', () => {
    const utcMoment = new Date('2026-12-19T19:30:00Z');
    expect(getKarachiDateKey(utcMoment)).toBe('2026-12-20');
    expect(getKarachiTimeHHMM(utcMoment)).toBe('00:30');
  });

  it('computes day, week, and month boundaries in PKT', () => {
    const moment = new Date('2026-12-19T10:00:00Z'); // Sat 15:00 PKT
    const day = getDayRangeUtc(moment);
    expect(day.dateKey).toBe('2026-12-19');
    expect(day.start.toISOString()).toBe('2026-12-18T19:00:00.000Z');
    expect(day.end.toISOString()).toBe('2026-12-19T18:59:59.999Z');

    const week = getWeekRangeUtc(moment);
    expect(week.startDateKey).toBe('2026-12-14'); // Monday
    expect(week.endDateKey).toBe('2026-12-20'); // Sunday

    const month = getMonthRangeUtc(moment);
    expect(month.startDateKey).toBe('2026-12-01');
    expect(month.endDateKey).toBe('2026-12-31');
  });

  it('sends reminder at or after 21:00 PKT only when daily target is incomplete', () => {
    const before9Pm = new Date('2026-12-19T15:59:00Z'); // 20:59 PKT
    const at9Pm = new Date('2026-12-19T16:00:00Z'); // 21:00 PKT

    expect(
      evaluateReminderDecision({
        isEnabled: true,
        reminderTime: '21:00',
        lastSentDatePkt: null,
        confirmedDailyTodayPaisa: toPaisa(100),
        dailyTargetPaisa: toPaisa(200),
        now: before9Pm,
      })
    ).toMatchObject({ shouldSend: false, reason: 'before_reminder_time' });

    const due = evaluateReminderDecision({
      isEnabled: true,
      reminderTime: '21:00',
      lastSentDatePkt: null,
      confirmedDailyTodayPaisa: toPaisa(100),
      dailyTargetPaisa: toPaisa(200),
      now: at9Pm,
    });
    expect(due.shouldSend).toBe(true);
    expect(due.remainingPaisa).toBe(toPaisa(100));

    const msg = formatReminderMessage({
      memberName: 'Ali',
      dailyTargetPaisa: toPaisa(200),
      confirmedTodayPaisa: toPaisa(100),
      remainingPaisa: due.remainingPaisa,
    });
    expect(msg).toContain('Dosti Savings Reminder!');
    expect(msg).toContain('Remaining: Rs. 100');

    expect(
      evaluateReminderDecision({
        isEnabled: true,
        reminderTime: '21:00',
        lastSentDatePkt: null,
        confirmedDailyTodayPaisa: toPaisa(200),
        dailyTargetPaisa: toPaisa(200),
        now: at9Pm,
      })
    ).toMatchObject({ shouldSend: false, reason: 'target_completed' });

    expect(
      evaluateReminderDecision({
        isEnabled: true,
        reminderTime: '21:00',
        lastSentDatePkt: '2026-12-19',
        confirmedDailyTodayPaisa: 0n,
        dailyTargetPaisa: toPaisa(200),
        now: at9Pm,
      })
    ).toMatchObject({ shouldSend: false, reason: 'already_sent_today' });

    expect(
      evaluateReminderDecision({
        isEnabled: false,
        reminderTime: '21:00',
        lastSentDatePkt: null,
        confirmedDailyTodayPaisa: 0n,
        dailyTargetPaisa: toPaisa(200),
        now: at9Pm,
      })
    ).toMatchObject({ shouldSend: false, reason: 'disabled' });
  });

  it('tracks Meta 24-hour customer service window accurately', () => {
    const now = new Date('2026-12-19T16:00:00Z');
    const inside = new Date('2026-12-18T17:00:00Z'); // 23h ago
    const outside = new Date('2026-12-18T15:00:00Z'); // 25h ago
    expect(isWithin24HourWindow(inside, now)).toBe(true);
    expect(isWithin24HourWindow(outside, now)).toBe(false);
    expect(isWithin24HourWindow(null, now)).toBe(false);
  });
});

