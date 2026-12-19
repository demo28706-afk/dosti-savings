/**
 * Timezone utilities strictly scoped to Asia/Karachi (PKT = UTC+05:00, no DST).
 * All database timestamps are stored in UTC (TIMESTAMPTZ); report grouping and
 * daily reminder scheduling always evaluate in Asia/Karachi.
 */

export const KARACHI_TZ = 'Asia/Karachi';
const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const dateKeyFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: KARACHI_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const timeHHMMFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: KARACHI_TZ,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const displayDateTimeFormatter = new Intl.DateTimeFormat('en-PK', {
  timeZone: KARACHI_TZ,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

export function getKarachiDateKey(date: Date = new Date()): string {
  // en-CA formats reliably as YYYY-MM-DD
  return dateKeyFormatter.format(date);
}

export function getKarachiTimeHHMM(date: Date = new Date()): string {
  const formatted = timeHHMMFormatter.format(date);
  // Guard against rare "24:00" formatting in older ICU builds
  return formatted.startsWith('24:') ? `00:${formatted.slice(3)}` : formatted;
}

export function formatKarachiDateTime(date: Date): string {
  return `${displayDateTimeFormatter.format(date)} PKT`;
}

export function isValidDateKey(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function isValidTimeHHMM(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function parseDateKeyToUtcMidnightPkt(dateKey: string): Date {
  if (!isValidDateKey(dateKey)) {
    throw new Error(`Invalid date key: "${dateKey}"`);
  }
  const [year, month, day] = dateKey.split('-').map(Number);
  // 00:00:00 PKT == previous day 19:00:00 UTC
  return new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0) - PKT_OFFSET_MS);
}

export function getDayRangeUtc(date: Date = new Date()): { start: Date; end: Date; dateKey: string } {
  const dateKey = getKarachiDateKey(date);
  const start = parseDateKeyToUtcMidnightPkt(dateKey);
  const end = new Date(start.getTime() + DAY_MS - 1);
  return { start, end, dateKey };
}

export function getWeekRangeUtc(date: Date = new Date()): {
  start: Date;
  end: Date;
  startDateKey: string;
  endDateKey: string;
} {
  const todayKey = getKarachiDateKey(date);
  const [year, month, day] = todayKey.split('-').map(Number);
  const pseudoUtc = new Date(Date.UTC(year, month - 1, day));
  const dayOfWeek = pseudoUtc.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const daysSinceMonday = (dayOfWeek + 6) % 7;

  const mondayUtc = new Date(pseudoUtc.getTime() - daysSinceMonday * DAY_MS);
  const sundayUtc = new Date(mondayUtc.getTime() + 6 * DAY_MS);

  const startDateKey = mondayUtc.toISOString().slice(0, 10);
  const endDateKey = sundayUtc.toISOString().slice(0, 10);

  const start = parseDateKeyToUtcMidnightPkt(startDateKey);
  const end = new Date(parseDateKeyToUtcMidnightPkt(endDateKey).getTime() + DAY_MS - 1);

  return { start, end, startDateKey, endDateKey };
}

export function getMonthRangeUtc(date: Date = new Date()): {
  start: Date;
  end: Date;
  startDateKey: string;
  endDateKey: string;
} {
  const todayKey = getKarachiDateKey(date);
  const [year, month] = todayKey.split('-').map(Number);
  const startDateKey = `${year}-${String(month).padStart(2, '0')}-01`;

  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const endDateKey = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

  const start = parseDateKeyToUtcMidnightPkt(startDateKey);
  const end = new Date(parseDateKeyToUtcMidnightPkt(endDateKey).getTime() + DAY_MS - 1);

  return { start, end, startDateKey, endDateKey };
}

export function daysInclusiveBetweenKeys(startDateKey: string, endDateKey: string): number {
  const start = parseDateKeyToUtcMidnightPkt(startDateKey).getTime();
  const end = parseDateKeyToUtcMidnightPkt(endDateKey).getTime();
  if (end < start) return 0;
  return Math.floor((end - start) / DAY_MS) + 1;
}

export function enumerateDateKeys(startDateKey: string, endDateKey: string): string[] {
  const count = daysInclusiveBetweenKeys(startDateKey, endDateKey);
  const startMs = parseDateKeyToUtcMidnightPkt(startDateKey).getTime();
  const keys: string[] = [];
  for (let i = 0; i < count; i += 1) {
    keys.push(getKarachiDateKey(new Date(startMs + i * DAY_MS)));
  }
  return keys;
}

export function isWithin24HourWindow(lastInboundAt: Date | null, now: Date = new Date()): boolean {
  if (!lastInboundAt) return false;
  return now.getTime() - lastInboundAt.getTime() < 24 * 60 * 60 * 1000;
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

