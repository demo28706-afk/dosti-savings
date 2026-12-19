import type { AppEnv } from '../config/env';
import { isWhatsAppConfigured } from '../config/env';
import type { ParsedInboundMessage } from '../types/domain';

export interface ReplyButton {
  id: string;
  title: string; // Meta max 20 chars
}

export interface ListRow {
  id: string;
  title: string; // Meta max 24 chars
  description?: string; // Meta max 72 chars
}

export interface ListSection {
  title: string; // Meta max 24 chars
  rows: ListRow[];
}

export interface WhatsAppClient {
  readonly configured: boolean;
  sendText(toWaId: string, body: string): Promise<string | null>;
  sendInteractiveButtons(params: {
    toWaId: string;
    bodyText: string;
    buttons: ReplyButton[];
    headerText?: string;
    footerText?: string;
  }): Promise<string | null>;
  sendInteractiveList(params: {
    toWaId: string;
    bodyText: string;
    buttonLabel: string;
    sections: ListSection[];
    headerText?: string;
    footerText?: string;
  }): Promise<string | null>;
  sendTemplate(params: {
    toWaId: string;
    templateName: string;
    languageCode: string;
    bodyParameters: string[];
  }): Promise<string | null>;
  downloadMedia(mediaId: string, maxBytes?: number): Promise<{ buffer: Buffer; mimeType: string }>;
  markAsRead(messageId: string): Promise<void>;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Official Meta WhatsApp Business Cloud API client.
 * Never uses unofficial WhatsApp automation libraries or web scraping.
 */
export class MetaWhatsAppClient implements WhatsAppClient {
  readonly configured: boolean;
  private readonly baseUrl: string;
  private readonly phoneNumberId: string;
  private readonly accessToken: string;

  constructor(env: AppEnv) {
    this.configured = isWhatsAppConfigured(env);
    this.phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID;
    this.accessToken = env.WHATSAPP_ACCESS_TOKEN;
    this.baseUrl = `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}`;
  }

  private async postMessage(payload: Record<string, unknown>): Promise<string | null> {
    if (!this.configured) {
      throw new Error(
        'WhatsApp Cloud API is not configured. Set WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID.'
      );
    }

    const url = `${this.baseUrl}/${encodeURIComponent(this.phoneNumberId)}/messages`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        ...payload,
      }),
    });

    const json = (await response.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string; code?: number };
    };

    if (!response.ok) {
      const errMsg = json.error?.message ?? `HTTP ${response.status}`;
      throw new Error(`Meta WhatsApp API error: ${errMsg}`);
    }

    return json.messages?.[0]?.id ?? null;
  }

  async sendText(toWaId: string, body: string): Promise<string | null> {
    return this.postMessage({
      to: toWaId,
      type: 'text',
      text: {
        preview_url: false,
        body: truncate(body, 4096),
      },
    });
  }

  async sendInteractiveButtons(params: {
    toWaId: string;
    bodyText: string;
    buttons: ReplyButton[];
    headerText?: string;
    footerText?: string;
  }): Promise<string | null> {
    if (params.buttons.length === 0 || params.buttons.length > 3) {
      throw new Error('Meta interactive buttons require between 1 and 3 buttons.');
    }

    const interactive: Record<string, unknown> = {
      type: 'button',
      body: { text: truncate(params.bodyText, 1024) },
      action: {
        buttons: params.buttons.map((btn) => ({
          type: 'reply',
          reply: {
            id: btn.id,
            title: truncate(btn.title, 20),
          },
        })),
      },
    };

    if (params.headerText) {
      interactive.header = { type: 'text', text: truncate(params.headerText, 60) };
    }
    if (params.footerText) {
      interactive.footer = { text: truncate(params.footerText, 60) };
    }

    return this.postMessage({
      to: params.toWaId,
      type: 'interactive',
      interactive,
    });
  }

  async sendInteractiveList(params: {
    toWaId: string;
    bodyText: string;
    buttonLabel: string;
    sections: ListSection[];
    headerText?: string;
    footerText?: string;
  }): Promise<string | null> {
    const totalRows = params.sections.reduce((sum, s) => sum + s.rows.length, 0);
    if (totalRows === 0 || totalRows > 10) {
      throw new Error(`Meta interactive list allows 1-10 total rows (got ${totalRows}).`);
    }

    const interactive: Record<string, unknown> = {
      type: 'list',
      body: { text: truncate(params.bodyText, 1024) },
      action: {
        button: truncate(params.buttonLabel, 20),
        sections: params.sections.map((section) => ({
          title: truncate(section.title, 24),
          rows: section.rows.map((row) => ({
            id: row.id,
            title: truncate(row.title, 24),
            ...(row.description ? { description: truncate(row.description, 72) } : {}),
          })),
        })),
      },
    };

    if (params.headerText) {
      interactive.header = { type: 'text', text: truncate(params.headerText, 60) };
    }
    if (params.footerText) {
      interactive.footer = { text: truncate(params.footerText, 60) };
    }

    return this.postMessage({
      to: params.toWaId,
      type: 'interactive',
      interactive,
    });
  }

  async sendTemplate(params: {
    toWaId: string;
    templateName: string;
    languageCode: string;
    bodyParameters: string[];
  }): Promise<string | null> {
    return this.postMessage({
      to: params.toWaId,
      type: 'template',
      template: {
        name: params.templateName,
        language: { code: params.languageCode },
        components:
          params.bodyParameters.length > 0
            ? [
                {
                  type: 'body',
                  parameters: params.bodyParameters.map((text) => ({
                    type: 'text',
                    text: truncate(text, 200),
                  })),
                },
              ]
            : undefined,
      },
    });
  }

  async downloadMedia(
    mediaId: string,
    maxBytes = 5 * 1024 * 1024
  ): Promise<{ buffer: Buffer; mimeType: string }> {
    if (!this.configured) {
      throw new Error('WhatsApp Cloud API is not configured.');
    }

    const metaResponse = await fetch(`${this.baseUrl}/${encodeURIComponent(mediaId)}`, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });

    if (!metaResponse.ok) {
      throw new Error(`Failed to fetch WhatsApp media metadata (${metaResponse.status}).`);
    }

    const metaJson = (await metaResponse.json()) as {
      url?: string;
      mime_type?: string;
      file_size?: number;
    };

    if (!metaJson.url) {
      throw new Error('WhatsApp media metadata missing download URL.');
    }
    if (metaJson.file_size && metaJson.file_size > maxBytes) {
      throw new Error(`Receipt file too large (${metaJson.file_size} bytes). Max is 5 MB.`);
    }

    const binaryResponse = await fetch(metaJson.url, {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });

    if (!binaryResponse.ok) {
      throw new Error(`Failed to download WhatsApp media (${binaryResponse.status}).`);
    }

    const arrayBuffer = await binaryResponse.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    if (buffer.length > maxBytes) {
      throw new Error(`Downloaded receipt exceeds max allowed size of 5 MB.`);
    }

    return {
      buffer,
      mimeType: metaJson.mime_type ?? binaryResponse.headers.get('content-type') ?? 'application/octet-stream',
    };
  }

  async markAsRead(messageId: string): Promise<void> {
    if (!this.configured) return;
    await fetch(`${this.baseUrl}/${encodeURIComponent(this.phoneNumberId)}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: messageId,
      }),
    }).catch(() => {
      // Non-fatal UX enhancement
    });
  }
}

/**
 * Extracts normalized inbound messages from a Meta WhatsApp webhook payload.
 */
export function parseMetaWebhookPayload(payload: unknown): ParsedInboundMessage[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as {
    object?: string;
    entry?: Array<{
      changes?: Array<{
        field?: string;
        value?: {
          contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
          messages?: Array<{
            id?: string;
            from?: string;
            timestamp?: string;
            type?: string;
            text?: { body?: string };
            interactive?: {
              type?: string;
              button_reply?: { id?: string; title?: string };
              list_reply?: { id?: string; title?: string };
            };
            button?: { payload?: string; text?: string };
            image?: { id?: string; mime_type?: string; caption?: string };
          }>;
        };
      }>;
    }>;
  };

  if (root.object !== 'whatsapp_business_account' || !Array.isArray(root.entry)) {
    return [];
  }

  const parsed: ParsedInboundMessage[] = [];

  for (const entry of root.entry) {
    for (const change of entry.changes ?? []) {
      if (change.field && change.field !== 'messages') continue;
      const value = change.value;
      if (!value?.messages || !Array.isArray(value.messages)) continue;

      const contactNames = new Map<string, string>();
      for (const contact of value.contacts ?? []) {
        if (contact.wa_id && contact.profile?.name) {
          contactNames.set(contact.wa_id, contact.profile.name);
        }
      }

      for (const msg of value.messages) {
        if (!msg.id || !msg.from) continue;
        const tsSeconds = msg.timestamp ? Number(msg.timestamp) : NaN;
        const timestamp = Number.isFinite(tsSeconds) ? new Date(tsSeconds * 1000) : new Date();
        const contactName = contactNames.get(msg.from);

        if (msg.type === 'text' && msg.text?.body) {
          parsed.push({
            messageId: msg.id,
            fromWaId: msg.from,
            contactName,
            timestamp,
            type: 'text',
            text: msg.text.body,
          });
        } else if (msg.type === 'interactive' && msg.interactive?.button_reply?.id) {
          parsed.push({
            messageId: msg.id,
            fromWaId: msg.from,
            contactName,
            timestamp,
            type: 'interactive_button',
            replyId: msg.interactive.button_reply.id,
            replyTitle: msg.interactive.button_reply.title,
          });
        } else if (msg.type === 'interactive' && msg.interactive?.list_reply?.id) {
          parsed.push({
            messageId: msg.id,
            fromWaId: msg.from,
            contactName,
            timestamp,
            type: 'interactive_list',
            replyId: msg.interactive.list_reply.id,
            replyTitle: msg.interactive.list_reply.title,
          });
        } else if (msg.type === 'button' && (msg.button?.payload || msg.button?.text)) {
          parsed.push({
            messageId: msg.id,
            fromWaId: msg.from,
            contactName,
            timestamp,
            type: 'button',
            replyId: msg.button.payload ?? msg.button.text,
            replyTitle: msg.button.text,
          });
        } else if (msg.type === 'image' && msg.image?.id) {
          parsed.push({
            messageId: msg.id,
            fromWaId: msg.from,
            contactName,
            timestamp,
            type: 'image',
            mediaId: msg.image.id,
            mediaMimeType: msg.image.mime_type,
            caption: msg.image.caption,
          });
        } else {
          parsed.push({
            messageId: msg.id,
            fromWaId: msg.from,
            contactName,
            timestamp,
            type: 'unsupported',
          });
        }
      }
    }
  }

  return parsed;
}

