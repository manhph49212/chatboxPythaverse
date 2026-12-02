import type { ChannelType } from '../types.js';

export interface SendMessageResult {
  externalMessageId?: string;
  delivered: boolean;
  note?: string;
}

export interface ChannelAdapter {
  readonly channel: ChannelType;
  readonly replyWindowHours: number | null;
  isConfigured(): boolean;
  sendMessage(externalUserId: string, text: string): Promise<SendMessageResult>;
}
