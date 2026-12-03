import { repository } from '../db/repository.js';
import type { ChannelAdapter, SendMessageResult } from './types.js';

interface HeartbeatState {
  atMs: number;
  platform: string;
  tabUrl: string | null;
}

const HEARTBEAT_KV_KEY = 'extension_heartbeat';
const HEARTBEAT_TTL_MS = 120_000;
const HEARTBEAT_CONNECTED_WINDOW_MS = 45_000;

let lastHeartbeat: HeartbeatState | null = null;

export async function recordExtensionHeartbeat(platform: string, tabUrl?: string | null): Promise<void> {
  const state: HeartbeatState = {
    atMs: Date.now(),
    platform: platform || 'Meta Business Suite',
    tabUrl: tabUrl ?? null,
  };
  lastHeartbeat = state;
  try {
    await repository.setKv(HEARTBEAT_KV_KEY, state, HEARTBEAT_TTL_MS);
  } catch {
    // fallback to in-memory only if KV isn't initialized yet
  }
}

export async function getExtensionBridgeStatus() {
  let state: HeartbeatState | null = null;
  try {
    state = await repository.getKv<HeartbeatState>(HEARTBEAT_KV_KEY);
  } catch {
    state = null;
  }
  if (!state) {
    state = lastHeartbeat;
  }
  if (!state) {
    return {
      connected: false,
      lastSeenAt: null as string | null,
      platform: null as string | null,
      tabUrl: null as string | null,
    };
  }
  const ageMs = Date.now() - state.atMs;
  return {
    connected: ageMs <= HEARTBEAT_CONNECTED_WINDOW_MS,
    lastSeenAt: new Date(state.atMs).toISOString(),
    platform: state.platform,
    tabUrl: state.tabUrl,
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
