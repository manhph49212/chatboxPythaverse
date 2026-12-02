import crypto from 'node:crypto';
import { config } from '../config.js';
import type { NormalizedIncomingMessage } from '../types.js';
import type { ChannelAdapter, SendMessageResult } from './types.js';

export const BOT_ECHO_METADATA = 'pythaverse_hitl_bot';

export function verifyMetaSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined): boolean {
  if (!config.metaAppSecret) {
    return config.allowUnsignedWebhooks;
  }
  if (!rawBody || !signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const expected = `sha256=${crypto.createHmac('sha256', config.metaAppSecret).update(rawBody).digest('hex')}`;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function verifyMessengerQuery(query: Record<string, unknown>): { ok: boolean; challenge?: string } {
  const mode = typeof query['hub.mode'] === 'string' ? query['hub.mode'] : '';
  const token = typeof query['hub.verify_token'] === 'string' ? query['hub.verify_token'] : '';
  const challenge = typeof query['hub.challenge'] === 'string' ? query['hub.challenge'] : '';
  if (mode === 'subscribe' && token === config.messenger.verifyToken) {
    return { ok: true, challenge };
  }
  return { ok: false };
}

interface MessengerEvent {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    metadata?: string;
    attachments?: Array<{ type?: string }>;
  };
  postback?: {
    mid?: string;
    title?: string;
    payload?: string;
  };
}

export function parseMessengerPayload(body: unknown): NormalizedIncomingMessage[] {
  const payload = body as { object?: string; entry?: Array<{ messaging?: MessengerEvent[] }> };
  if (!payload || payload.object !== 'page' || !Array.isArray(payload.entry)) {
    return [];
  }

  const results: NormalizedIncomingMessage[] = [];
  for (const entry of payload.entry) {
    for (const evt of entry.messaging ?? []) {
      const timestampMs = typeof evt.timestamp === 'number' ? evt.timestamp : Date.now();

      if (evt.message) {
        const isEcho = Boolean(evt.message.is_echo);
        if (isEcho && evt.message.metadata === BOT_ECHO_METADATA) {
          continue;
        }
        const externalUserId = isEcho ? evt.recipient?.id : evt.sender?.id;
        if (!externalUserId) continue;

        let text = (evt.message.text ?? '').trim();
        if (!text && Array.isArray(evt.message.attachments) && evt.message.attachments.length > 0) {
          const types = evt.message.attachments.map((a) => a.type ?? 'file').join(', ');
          text = `[Phụ huynh gửi tệp đính kèm: ${types}]`;
        }
        if (!text) continue;

        results.push({
          channel: 'messenger',
          externalUserId,
          displayName: `Facebook User ${externalUserId.slice(-6)}`,
          text,
          externalMessageId: evt.message.mid ?? `fb_${externalUserId}_${timestampMs}`,
          timestampMs,
          isEcho,
          echoMetadata: evt.message.metadata,
          rawPayload: evt,
        });
      } else if (evt.postback && evt.sender?.id) {
        const text = (evt.postback.title || evt.postback.payload || '').trim();
        if (!text) continue;
        results.push({
          channel: 'messenger',
          externalUserId: evt.sender.id,
          displayName: `Facebook User ${evt.sender.id.slice(-6)}`,
          text,
          externalMessageId: evt.postback.mid ?? `fb_pb_${evt.sender.id}_${timestampMs}`,
          timestampMs,
          rawPayload: evt,
        });
      }
    }
  }
  return results;
}

export class MessengerAdapter implements ChannelAdapter {
  readonly channel = 'messenger' as const;
  readonly replyWindowHours = 24;

  isConfigured(): boolean {
    return Boolean(config.messenger.pageAccessToken);
  }

  async sendMessage(externalUserId: string, text: string): Promise<SendMessageResult> {
    if (!config.messenger.pageAccessToken) {
      throw new Error('Thiếu MESSENGER_PAGE_ACCESS_TOKEN trong .env nên chưa thể gửi tin nhắn sang Facebook Messenger.');
    }

    const url = `https://graph.facebook.com/v21.0/me/messages?access_token=${encodeURIComponent(
      config.messenger.pageAccessToken,
    )}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_type: 'RESPONSE',
        recipient: { id: externalUserId },
        message: {
          text,
          metadata: BOT_ECHO_METADATA,
        },
      }),
    });

    const data = (await response.json().catch(() => ({}))) as {
      message_id?: string;
      error?: { message?: string };
    };
    if (!response.ok) {
      throw new Error(`Facebook Graph API lỗi (${response.status}): ${data.error?.message ?? 'Unknown error'}`);
    }

    return {
      delivered: true,
      externalMessageId: data.message_id,
    };
  }
}
