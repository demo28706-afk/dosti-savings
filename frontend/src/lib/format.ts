import type { PaymentMethod } from './types';

export function formatPkr(amount: number, showDecimals = false): string {
  const formatted = new Intl.NumberFormat('en-PK', {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: amount % 1 === 0 && !showDecimals ? 0 : 2,
  }).format(Math.abs(amount));
  const prefix = amount < 0 ? '-' : '';
  return `${prefix}Rs. ${formatted}`;
}

export function formatDateTimePkt(isoString: string): string {
  const date = new Date(isoString);
  return (
    new Intl.DateTimeFormat('en-PK', {
      timeZone: 'Asia/Karachi',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date) + ' PKT'
  );
}

export function formatShortDatePkt(isoString: string): string {
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: 'Asia/Karachi',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(new Date(isoString));
}

export function getTodayPktDateInput(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function formatPaymentMethod(method: PaymentMethod): string {
  if (method === 'JAZZCASH') return 'JazzCash';
  if (method === 'EASYPAISA') return 'Easypaisa';
  return 'Other';
}

export function relativeTime(isoString: string): string {
  const diffMs = Date.now() - new Date(isoString).getTime();
  const min = Math.floor(diffMs / 60_000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min}m ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return formatShortDatePkt(isoString);
}

