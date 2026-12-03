import type { Response } from 'express';

export type RealtimeEventType =
  | 'connected'
  | 'conversation_updated'
  | 'conversation_deleted'
  | 'message_created'
  | 'draft_created'
  | 'draft_updated'
  | 'faq_updated'
  | 'media_updated'
  | 'knowledge_updated'
  | 'outbox_updated'
  | 'bridge_status'
  | 'presence_updated';

const clients = new Set<Response>();

export function registerSseClient(res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  clients.add(res);
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, timestamp: new Date().toISOString() })}\n\n`);

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
      clients.delete(res);
    }
  }, 25_000);

  res.on('close', () => {
    clearInterval(keepAlive);
    clients.delete(res);
  });
}

export function broadcastEvent(event: RealtimeEventType, data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}
