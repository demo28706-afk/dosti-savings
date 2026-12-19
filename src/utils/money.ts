/**
 * Integer-safe PKR money helpers.
 * All arithmetic is performed in integer paisa (1 PKR = 100 paisa) using bigint
 * to eliminate IEEE-754 floating-point rounding bugs.
 */

export const PAISA_PER_RUPEE = 100n;
export const MAX_TRANSACTION_PKR = 10_000_000; // Rs. 10,000,000 sanity cap

export function toPaisa(value: string | number | { toString(): string }): bigint {
  const raw = typeof value === 'number' ? value.toFixed(2) : value.toString().trim();
  const normalized = raw.replace(/,/g, '');

  if (!/^-?\d+(\.\d{1,2})?$/.test(normalized)) {
    throw new Error(`Invalid PKR amount: "${raw}"`);
  }

  const negative = normalized.startsWith('-');
  const unsigned = negative ? normalized.slice(1) : normalized;
  const [wholePart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = fracPart.padEnd(2, '0');
  const total = BigInt(wholePart) * PAISA_PER_RUPEE + BigInt(paddedFrac);
  return negative ? -total : total;
}

export function paisaToDecimalString(paisa: bigint): string {
  const negative = paisa < 0n;
  const abs = negative ? -paisa : paisa;
  const whole = abs / PAISA_PER_RUPEE;
  const frac = (abs % PAISA_PER_RUPEE).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

export function paisaToNumber(paisa: bigint): number {
  return Number(paisaToDecimalString(paisa));
}

export function formatPkr(value: bigint | number | string | { toString(): string }): string {
  const paisa = typeof value === 'bigint' ? value : toPaisa(value);
  const negative = paisa < 0n;
  const abs = negative ? -paisa : paisa;
  const whole = abs / PAISA_PER_RUPEE;
  const frac = abs % PAISA_PER_RUPEE;

  const formattedWhole = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const sign = negative ? '-' : '';

  if (frac === 0n) {
    return `${sign}Rs. ${formattedWhole}`;
  }
  return `${sign}Rs. ${formattedWhole}.${frac.toString().padStart(2, '0')}`;
}

export function parseUserAmountPkr(input: string): bigint | null {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/\b(?:rs\.?|pkr|rupees?|rupay|rupye)(?=\s|$|\d)/g, '')
    .replace(/,/g, '')
    .trim();

  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }

  try {
    const paisa = toPaisa(cleaned);
    if (paisa <= 0n) return null;
    if (paisa > BigInt(MAX_TRANSACTION_PKR) * PAISA_PER_RUPEE) return null;
    return paisa;
  } catch {
    return null;
  }
}

export function clampZero(paisa: bigint): bigint {
  return paisa < 0n ? 0n : paisa;
}

