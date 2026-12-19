/**
 * Strict international phone number normalization (E.164).
 * Meta WhatsApp Cloud API supplies `wa_id` as digits without a leading '+'.
 */

export function normalizePhoneE164(input: string): string {
  const stripped = input
    .trim()
    .replace(/^whatsapp:/i, '')
    .replace(/[\s\-().]/g, '');

  let normalized = stripped;
  if (normalized.startsWith('00')) {
    normalized = `+${normalized.slice(2)}`;
  } else if (/^03\d{9}$/.test(normalized)) {
    // Pakistani local mobile format convenience -> +923xxxxxxxxx
    normalized = `+92${normalized.slice(1)}`;
  } else if (!normalized.startsWith('+') && /^\d{8,15}$/.test(normalized)) {
    normalized = `+${normalized}`;
  }

  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
    throw new Error(
      `Invalid international phone number "${input}". Use E.164 format like +923001234567.`
    );
  }

  return normalized;
}

export function toWaId(phoneE164: string): string {
  return normalizePhoneE164(phoneE164).slice(1);
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 6) return '***';
  return `+${digits.slice(0, 3)}****${digits.slice(-3)}`;
}

