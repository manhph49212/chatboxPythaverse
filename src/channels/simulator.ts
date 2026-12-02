import type { ChannelAdapter, SendMessageResult } from './types.js';

export class SimulatorAdapter implements ChannelAdapter {
  readonly channel = 'simulator' as const;
  readonly replyWindowHours = null;

  isConfigured(): boolean {
    return true;
  }

  async sendMessage(externalUserId: string, _text: string): Promise<SendMessageResult> {
    return {
      delivered: true,
      externalMessageId: `sim_out_${externalUserId}_${Date.now()}`,
      note: 'Delivered to built-in Parent Simulator UI',
    };
  }
}
