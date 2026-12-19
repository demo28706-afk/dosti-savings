import crypto from 'node:crypto';
import type { AppEnv } from '../config/env';
import { isSupabaseStorageConfigured } from '../config/env';

export const ALLOWED_RECEIPT_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024; // 5 MB

export interface StoredReceipt {
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
}

export interface ReceiptStorage {
  readonly enabled: boolean;
  uploadReceipt(params: {
    groupId: string;
    memberId: string;
    buffer: Buffer;
    declaredMimeType?: string;
  }): Promise<StoredReceipt>;
  createSignedViewUrl(storageKey: string, ttlSeconds?: number): Promise<string | null>;
}

/**
 * Validates file signature (magic bytes) so renamed malicious files cannot be stored.
 */
export function detectImageMimeType(buffer: Buffer): string | null {
  if (buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WEBP: "RIFF"...."WEBP"
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

function extensionForMime(mimeType: string): string {
  switch (mimeType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    default:
      throw new Error(`Unsupported receipt mime type: ${mimeType}`);
  }
}

/**
 * Private Supabase Storage adapter.
 * Bucket MUST be configured as private (public = false).
 * Receipts are never exposed via public URLs; only short-lived signed URLs are supported.
 */
export class SupabasePrivateStorage implements ReceiptStorage {
  readonly enabled = true;
  private readonly baseUrl: string;
  private readonly serviceRoleKey: string;
  private readonly bucket: string;
  private readonly defaultTtlSeconds: number;

  constructor(env: AppEnv) {
    this.baseUrl = env.SUPABASE_URL.replace(/\/+$/, '');
    this.serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;
    this.bucket = env.SUPABASE_RECEIPTS_BUCKET;
    this.defaultTtlSeconds = env.RECEIPT_SIGNED_URL_TTL_SECONDS;
  }

  async uploadReceipt(params: {
    groupId: string;
    memberId: string;
    buffer: Buffer;
    declaredMimeType?: string;
  }): Promise<StoredReceipt> {
    if (params.buffer.length === 0 || params.buffer.length > MAX_RECEIPT_BYTES) {
      throw new Error(`Receipt size must be between 1 byte and ${MAX_RECEIPT_BYTES / (1024 * 1024)} MB.`);
    }

    const detectedMime = detectImageMimeType(params.buffer);
    if (!detectedMime || !ALLOWED_RECEIPT_MIME_TYPES.has(detectedMime)) {
      throw new Error('Only JPEG, PNG, or WEBP receipt images are allowed.');
    }

    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const ext = extensionForMime(detectedMime);
    const key = `${params.groupId}/${year}/${month}/${params.memberId}/${crypto.randomUUID()}.${ext}`;

    const uploadUrl = `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucket)}/${key}`;
    const response = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.serviceRoleKey}`,
        apikey: this.serviceRoleKey,
        'Content-Type': detectedMime,
        'x-upsert': 'false',
      },
      body: new Uint8Array(params.buffer),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'unknown error');
      throw new Error(`Private receipt upload failed (${response.status}): ${errorText.slice(0, 200)}`);
    }

    return {
      storageKey: key,
      mimeType: detectedMime,
      sizeBytes: params.buffer.length,
    };
  }

  async createSignedViewUrl(storageKey: string, ttlSeconds = this.defaultTtlSeconds): Promise<string | null> {
    const signUrl = `${this.baseUrl}/storage/v1/object/sign/${encodeURIComponent(this.bucket)}/${storageKey}`;
    const response = await fetch(signUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.serviceRoleKey}`,
        apikey: this.serviceRoleKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ expiresIn: ttlSeconds }),
    });

    if (!response.ok) {
      return null;
    }

    const body = (await response.json()) as { signedURL?: string };
    if (!body.signedURL) return null;
    if (body.signedURL.startsWith('http')) return body.signedURL;
    return `${this.baseUrl}/storage/v1${body.signedURL}`;
  }
}

export class DisabledReceiptStorage implements ReceiptStorage {
  readonly enabled = false;

  async uploadReceipt(): Promise<StoredReceipt> {
    throw new Error(
      'Private receipt storage is not configured yet. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and SUPABASE_RECEIPTS_BUCKET.'
    );
  }

  async createSignedViewUrl(): Promise<string | null> {
    return null;
  }
}

export function createReceiptStorage(env: AppEnv): ReceiptStorage {
  if (isSupabaseStorageConfigured(env)) {
    return new SupabasePrivateStorage(env);
  }
  return new DisabledReceiptStorage();
}

