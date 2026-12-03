import type { ChannelType } from '../types.js';
import type { ChannelAdapter } from './types.js';
import { MessengerAdapter } from './messenger.js';
import { WhatsAppAdapter } from './whatsapp.js';
import { TelegramAdapter } from './telegram.js';
import { ExtensionBridgeAdapter, getExtensionBridgeStatus } from './extension.js';
import { SimulatorAdapter } from './simulator.js';

const adapters: Record<ChannelType, ChannelAdapter> = {
  messenger: new MessengerAdapter(),
  whatsapp: new WhatsAppAdapter(),
  telegram: new TelegramAdapter(),
  extension: new ExtensionBridgeAdapter(),
  simulator: new SimulatorAdapter(),
};

export function getChannelAdapter(channel: ChannelType): ChannelAdapter {
  return adapters[channel];
}

export async function getChannelsStatus() {
  const extStatus = await getExtensionBridgeStatus();
  return {
    messenger: {
      configured: adapters.messenger.isConfigured(),
      replyWindowHours: adapters.messenger.replyWindowHours,
    },
    whatsapp: {
      configured: adapters.whatsapp.isConfigured(),
      replyWindowHours: adapters.whatsapp.replyWindowHours,
    },
    telegram: {
      configured: adapters.telegram.isConfigured(),
      replyWindowHours: adapters.telegram.replyWindowHours,
    },
    extension: {
      configured: adapters.extension.isConfigured(),
      replyWindowHours: adapters.extension.replyWindowHours,
      ...extStatus,
    },
    simulator: {
      configured: adapters.simulator.isConfigured(),
      replyWindowHours: adapters.simulator.replyWindowHours,
    },
  };
}
