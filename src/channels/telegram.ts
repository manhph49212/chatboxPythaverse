import crypto from 'node:crypto';
import { config } from '../config.js';
import type { NormalizedIncomingMessage } from '../types.js';
import type { ChannelAdapter, SendMessageResult } from './types.js';

export function verifyTelegramSecret(headerValue: string | undefined): boolean {
  if (!config.telegram.webhookSecret) {
    return true;
  }
  if (!headerValue) {
    return false;
  }
  const expectedBuf = Buffer.from(config.telegram.webhookSecret, 'utf8');
  const providedBuf = Buffer.from(headerValue, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

interface TelegramMessage {
  message_id?: number;
  date?: number;
  text?: string;
  caption?: string;
  from?: {
    id?: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  chat?: {
    id?: number;
    title?: string;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
}

export function parseTelegramPayload(body: unknown): NormalizedIncomingMessage[] {
  const payload = body as { message?: TelegramMessage; edited_message?: TelegramMessage };
  const msg = payload?.message ?? payload?.edited_message;
  if (!msg || !msg.chat?.id || msg.from?.is_bot) {
    return [];
  }

  const rawText = (msg.text ?? msg.caption ?? '').trim();
  if (!rawText) {
    return [];
  }

  // Handle /start command nicely as an initial greeting
  const text = rawText === '/start' ? 'Xin chào Pythaverse, tôi muốn tìm hiểu về cuộc thi AIROC 2026.' : rawText;

  const fullName = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ').trim();
  const displayName =
    fullName ||
    msg.from?.username ||
    msg.chat.title ||
    `Telegram ${msg.chat.id}`;

  const timestampMs = typeof msg.date === 'number' ? msg.date * 1000 : Date.now();
  const chatId = String(msg.chat.id);
  const externalMessageId = `tg_${chatId}_${msg.message_id ?? timestampMs}`;

  return [
    {
      channel: 'telegram',
      externalUserId: chatId,
      displayName,
      text,
      externalMessageId,
      timestampMs,
      rawPayload: payload,
    },
  ];
}

export class TelegramAdapter implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  readonly replyWindowHours = null;

  isConfigured(): boolean {
    return Boolean(config.telegram.botToken);
  }

  async sendMessage(externalUserId: string, text: string): Promise<SendMessageResult> {
    if (!config.telegram.botToken) {
      throw new Error('Thiếu TELEGRAM_BOT_TOKEN trong .env nên chưa thể gửi tin nhắn Telegram.');
    }

    const url = `https://api.telegram.org/bot${encodeURIComponent(config.telegram.botToken)}/sendMessage`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: externalUserId,
        text,
      }),
    });

    const data = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      result?: { message_id?: number };
    };
    if (!response.ok || !data.ok) {
      throw new Error(`Telegram API lỗi (${response.status}): ${data.description ?? 'Unknown error'}`);
    }

    return {
      delivered: true,
      externalMessageId: data.result?.message_id ? `tg_out_${externalUserId}_${data.result.message_id}` : undefined,
    };
  }
}
