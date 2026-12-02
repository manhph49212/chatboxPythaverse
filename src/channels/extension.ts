import type { ChannelAdapter, SendMessageResult } from './types.js';

interface HeartbeatState {
  atMs: number;
  platform: string;
  tabUrl: string | null;
}

let lastHeartbeat: HeartbeatState | null = null;

export function recordExtensionHeartbeat(platform: string, tabUrl?: string | null): void {
  lastHeartbeat = {
    atMs: Date.now(),
    platform: platform || 'Meta Business Suite',
    tabUrl: tabUrl ?? null,
  };
}

export function getExtensionBridgeStatus() {
  if (!lastHeartbeat) {
    return {
      connected: false,
      lastSeenAt: null as string | null,
      platform: null as string | null,
      tabUrl: null as string | null,
    };
  }
  const ageMs = Date.now() - lastHeartbeat.atMs;
  return {
    connected: ageMs <= 35_000,
    lastSeenAt: new Date(lastHeartbeat.atMs).toISOString(),
    platform: lastHeartbeat.platform,
    tabUrl: lastHeartbeat.tabUrl,
  };
}

export class ExtensionBridgeAdapter implements ChannelAdapter {
  readonly channel = 'extension' as const;
  readonly replyWindowHours = null;

  isConfigured(): boolean {
    return true;
  }

  async sendMessage(externalUserId: string, _text: string): Promise<SendMessageResult> {
    return {
      delivered: true,
      externalMessageId: `ext_out_${externalUserId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      note: 'Queued for Chrome Extension delivery',
    };
  }
}
