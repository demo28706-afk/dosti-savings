import type { PaymentMethod, ContributionType } from '@prisma/client';

export function formatPaymentMethod(method: PaymentMethod): string {
  switch (method) {
    case 'JAZZCASH':
      return 'JazzCash';
    case 'EASYPAISA':
      return 'Easypaisa';
    case 'OTHER':
      return 'Other';
  }
}

export function formatContributionType(type: ContributionType): string {
  return type === 'DAILY' ? 'Daily Savings' : 'Extra Savings';
}

export function parsePaymentMethod(input: string): PaymentMethod | null {
  const normalized = input.trim().toLowerCase();
  if (['1', 'jazzcash', 'jazz cash', 'jazz', 'jc'].includes(normalized)) {
    return 'JAZZCASH';
  }
  if (['2', 'easypaisa', 'easy paisa', 'ep', 'easy'].includes(normalized)) {
    return 'EASYPAISA';
  }
  if (['3', 'other', 'bank', 'cash', 'raast', 'sadapay', 'nayapay', 'dusra'].includes(normalized)) {
    return 'OTHER';
  }
  return null;
}

export function parseSkipKeyword(input: string): boolean {
  return ['skip', 'none', 'no', 'n/a', '-', 'nahi', 'chor do', 'chhor do'].includes(
    input.trim().toLowerCase()
  );
}

export function parseAffirmative(input: string): boolean {
  return ['yes', 'y', 'haan', 'han', 'ha', 'ok', 'confirm', 'approve', 'theek', 'ji', 'done'].includes(
    input.trim().toLowerCase()
  );
}

export function parseNegative(input: string): boolean {
  return ['no', 'n', 'nahi', 'na', 'cancel', 'reject', 'stop', 'band', 'mat'].includes(
    input.trim().toLowerCase()
  );
}

export function detectRomanUrdu(input: string): boolean {
  return /\b(salam|assalam|aoa|jama|baki|hisab|hisaab|aaj|mera|meri|kitna|kitne|nikal|nikalna|madad|haan|nahi|rupay|rupye|bheja|daala|karo|batao|hafta|mahina|kul)\b/i.test(
    input
  );
}

export function sanitizeUserText(input: string, maxLen = 300): string {
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

