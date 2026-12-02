import { config } from '../config.js';
import type { NormalizedIncomingMessage } from '../types.js';
import type { ChannelAdapter, SendMessageResult } from './types.js';

export function verifyWhatsAppQuery(query: Record<string, unknown>): { ok: boolean; challenge?: string } {
  const mode = typeof query['hub.mode'] === 'string' ? query['hub.mode'] : '';
  const token = typeof query['hub.verify_token'] === 'string' ? query['hub.verify_token'] : '';
  const challenge = typeof query['hub.challenge'] === 'string' ? query['hub.challenge'] : '';
  if (mode === 'subscribe' && token === config.whatsapp.verifyToken) {
    return { ok: true, challenge };
  }
  return { ok: false };
}

interface WhatsAppMessage {
  id?: string;
  from?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  button?: { text?: string; payload?: string };
  interactive?: {
    button_reply?: { title?: string; id?: string };
    list_reply?: { title?: string; id?: string };
  };
}

interface WhatsAppChangeValue {
  contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
  messages?: WhatsAppMessage[];
}

export function parseWhatsAppPayload(body: unknown): NormalizedIncomingMessage[] {
  const payload = body as {
    object?: string;
    entry?: Array<{ changes?: Array<{ field?: string; value?: WhatsAppChangeValue }> }>;
  };
  if (!payload || payload.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) {
    return [];
  }

  const results: NormalizedIncomingMessage[] = [];
  for (const entry of payload.entry) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      if (!value || !Array.isArray(value.messages)) continue;

      const nameMap = new Map<string, string>();
      for (const contact of value.contacts ?? []) {
        if (contact.wa_id && contact.profile?.name) {
          nameMap.set(contact.wa_id, contact.profile.name);
        }
      }

      for (const msg of value.messages) {
        if (!msg.from) continue;
        const tsSec = Number.parseInt(msg.timestamp ?? '', 10);
        const timestampMs = Number.isFinite(tsSec) ? tsSec * 1000 : Date.now();

        let text = '';
        if (msg.type === 'text' && msg.text?.body) {
          text = msg.text.body.trim();
        } else if (msg.type === 'button' && msg.button?.text) {
          text = msg.button.text.trim();
        } else if (msg.type === 'interactive') {
          text = (
            msg.interactive?.button_reply?.title ??
            msg.interactive?.list_reply?.title ??
            ''
          ).trim();
        } else if (msg.type) {
          text = `[Phụ huynh gửi tin nhắn dạng ${msg.type} trên WhatsApp]`;
        }

        if (!text) continue;

        results.push({
          channel: 'whatsapp',
          externalUserId: msg.from,
          displayName: nameMap.get(msg.from) ?? `WhatsApp +${msg.from}`,
          text,
          externalMessageId: msg.id ?? `wa_${msg.from}_${timestampMs}`,
          timestampMs,
          rawPayload: msg,
        });
      }
    }
  }
  return results;
}

export class WhatsAppAdapter implements ChannelAdapter {
  readonly channel = 'whatsapp' as const;
  readonly replyWindowHours = 24;

  isConfigured(): boolean {
    return Boolean(config.whatsapp.accessToken && config.whatsapp.phoneNumberId);
  }

  async sendMessage(externalUserId: string, text: string): Promise<SendMessageResult> {
    if (!config.whatsapp.accessToken || !config.whatsapp.phoneNumberId) {
      throw new Error(
        'Thiếu WHATSAPP_ACCESS_TOKEN hoặc WHATSAPP_PHONE_NUMBER_ID trong .env nên chưa thể gửi tin nhắn WhatsApp.',
      );
    }

    const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(config.whatsapp.phoneNumberId)}/messages`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.whatsapp.accessToken}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: externalUserId,
        type: 'text',
        text: {
          preview_url: false,
          body: text,
        },
      }),
    });

    const data = (await response.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string };
    };
    if (!response.ok) {
      throw new Error(`WhatsApp Cloud API lỗi (${response.status}): ${data.error?.message ?? 'Unknown error'}`);
    }

    return {
      delivered: true,
      externalMessageId: data.messages?.[0]?.id,
    };
  }
}
