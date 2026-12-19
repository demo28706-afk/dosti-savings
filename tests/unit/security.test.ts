import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { detectImageMimeType } from '../../src/services/storage.service';
import { parseMetaWebhookPayload } from '../../src/services/whatsapp.service';
import { isUuid, safeEqualSecret, verifyMetaWebhookSignature } from '../../src/utils/crypto';
import { normalizePhoneE164, toWaId } from '../../src/utils/phone';

describe('Security & webhook verification', () => {
  it('verifies valid Meta HMAC-SHA256 webhook signature and rejects tampered payloads', () => {
    const secret = 'test-meta-app-secret';
    const rawBody = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account' }), 'utf8');
    const validSig = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;

    expect(verifyMetaWebhookSignature(rawBody, validSig, secret)).toBe(true);
    expect(verifyMetaWebhookSignature(Buffer.from('tampered'), validSig, secret)).toBe(false);
    expect(verifyMetaWebhookSignature(rawBody, 'sha256=deadbeef', secret)).toBe(false);
    expect(verifyMetaWebhookSignature(rawBody, undefined, secret)).toBe(false);
  });

  it('compares admin secrets in constant time safely', () => {
    expect(safeEqualSecret('abc123', 'abc123')).toBe(true);
    expect(safeEqualSecret('abc124', 'abc123')).toBe(false);
    expect(safeEqualSecret('short', 'longer')).toBe(false);
    expect(safeEqualSecret(undefined, 'abc123')).toBe(false);
  });

  it('normalizes Pakistani and international E.164 phone numbers', () => {
    expect(normalizePhoneE164('+92 300 1234567')).toBe('+923001234567');
    expect(normalizePhoneE164('00923001234567')).toBe('+923001234567');
    expect(normalizePhoneE164('03001234567')).toBe('+923001234567');
    expect(toWaId('+923001234567')).toBe('923001234567');
    expect(() => normalizePhoneE164('invalid-phone')).toThrow();
  });

  it('parses text, interactive button, list reply, and image messages from Meta webhooks', () => {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                contacts: [{ wa_id: '923001234567', profile: { name: 'Ali' } }],
                messages: [
                  { id: 'wamid.1', from: '923001234567', timestamp: '1766152800', type: 'text', text: { body: '/menu' } },
                  {
                    id: 'wamid.2',
                    from: '923001234567',
                    timestamp: '1766152805',
                    type: 'interactive',
                    interactive: {
                      type: 'button_reply',
                      button_reply: { id: 'dep:approve:123', title: 'Approve' },
                    },
                  },
                  {
                    id: 'wamid.3',
                    from: '923001234567',
                    timestamp: '1766152810',
                    type: 'interactive',
                    interactive: {
                      type: 'list_reply',
                      list_reply: { id: 'menu:combined', title: 'Combined Savings' },
                    },
                  },
                  {
                    id: 'wamid.4',
                    from: '923001234567',
                    timestamp: '1766152815',
                    type: 'image',
                    image: { id: 'media-999', mime_type: 'image/jpeg', caption: 'JazzCash receipt' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const parsed = parseMetaWebhookPayload(payload);
    expect(parsed).toHaveLength(4);
    expect(parsed[0]).toMatchObject({ messageId: 'wamid.1', type: 'text', text: '/menu', contactName: 'Ali' });
    expect(parsed[1]).toMatchObject({ messageId: 'wamid.2', type: 'interactive_button', replyId: 'dep:approve:123' });
    expect(parsed[2]).toMatchObject({ messageId: 'wamid.3', type: 'interactive_list', replyId: 'menu:combined' });
    expect(parsed[3]).toMatchObject({ messageId: 'wamid.4', type: 'image', mediaId: 'media-999' });
  });

  it('validates UUID format to avoid PostgreSQL 22P02 cast errors on transaction codes', () => {
    expect(isUuid('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    expect(isUuid('DS-DEP-AB12CD34')).toBe(false);
    expect(isUuid('DS-WDR-AB12CD34')).toBe(false);
    expect(isUuid('DS-TGT-AB12CD34')).toBe(false);
  });

  it('validates receipt image magic bytes strictly', () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const webp = Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary');
    const fake = Buffer.from('not-an-image-script', 'utf8');

    expect(detectImageMimeType(jpeg)).toBe('image/jpeg');
    expect(detectImageMimeType(png)).toBe('image/png');
    expect(detectImageMimeType(webp)).toBe('image/webp');
    expect(detectImageMimeType(fake)).toBeNull();
  });
});

