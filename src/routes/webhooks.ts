import { Router, type Request, type Response } from 'express';
import { config } from '../config.js';
import {
  parseMessengerPayload,
  verifyMessengerQuery,
  verifyMetaSignature,
} from '../channels/messenger.js';
import { parseWhatsAppPayload, verifyWhatsAppQuery } from '../channels/whatsapp.js';
import { parseTelegramPayload, verifyTelegramSecret } from '../channels/telegram.js';
import { handleIncomingMessage } from '../services/hitl.js';

export interface RequestWithRawBody extends Request {
  rawBody?: Buffer;
}

export const webhooksRouter = Router();

// Facebook Messenger Webhook Verification (GET)
webhooksRouter.get('/messenger', (req: Request, res: Response) => {
  const result = verifyMessengerQuery(req.query as Record<string, unknown>);
  if (result.ok) {
    res.status(200).send(result.challenge ?? '');
    return;
  }
  res.status(403).send('Verification failed');
});

// Facebook Messenger Inbound Events (POST)
webhooksRouter.post('/messenger', async (req: RequestWithRawBody, res: Response) => {
  const sig = req.header('x-hub-signature-256');
  if (!verifyMetaSignature(req.rawBody, sig)) {
    res.status(403).json({ error: 'Invalid Meta webhook signature' });
    return;
  }

  const events = parseMessengerPayload(req.body);
  if (config.isServerless) {
    await Promise.all(
      events.map((msg) =>
        handleIncomingMessage(msg, { immediate: true }).catch((err) => {
          console.error('[Webhook/Messenger] Error processing event:', err);
        }),
      ),
    );
    res.status(200).send('EVENT_RECEIVED');
    return;
  }

  res.status(200).send('EVENT_RECEIVED');

  for (const msg of events) {
    void handleIncomingMessage(msg).catch((err) => {
      console.error('[Webhook/Messenger] Error processing event:', err);
    });
  }
});

// WhatsApp Cloud API Webhook Verification (GET)
webhooksRouter.get('/whatsapp', (req: Request, res: Response) => {
  const result = verifyWhatsAppQuery(req.query as Record<string, unknown>);
  if (result.ok) {
    res.status(200).send(result.challenge ?? '');
    return;
  }
  res.status(403).send('Verification failed');
});

// WhatsApp Cloud API Inbound Events (POST)
webhooksRouter.post('/whatsapp', async (req: RequestWithRawBody, res: Response) => {
  const sig = req.header('x-hub-signature-256');
  if (!verifyMetaSignature(req.rawBody, sig)) {
    res.status(403).json({ error: 'Invalid Meta webhook signature' });
    return;
  }

  const events = parseWhatsAppPayload(req.body);
  if (config.isServerless) {
    await Promise.all(
      events.map((msg) =>
        handleIncomingMessage(msg, { immediate: true }).catch((err) => {
          console.error('[Webhook/WhatsApp] Error processing event:', err);
        }),
      ),
    );
    res.status(200).send('EVENT_RECEIVED');
    return;
  }

  res.status(200).send('EVENT_RECEIVED');

  for (const msg of events) {
    void handleIncomingMessage(msg).catch((err) => {
      console.error('[Webhook/WhatsApp] Error processing event:', err);
    });
  }
});

// Telegram Bot Webhook Inbound Events (POST)
webhooksRouter.post('/telegram', async (req: Request, res: Response) => {
  const secret = req.header('x-telegram-bot-api-secret-token');
  if (!verifyTelegramSecret(secret)) {
    res.status(403).json({ error: 'Invalid Telegram secret token' });
    return;
  }

  const events = parseTelegramPayload(req.body);
  if (config.isServerless) {
    await Promise.all(
      events.map((msg) =>
        handleIncomingMessage(msg, { immediate: true }).catch((err) => {
          console.error('[Webhook/Telegram] Error processing event:', err);
        }),
      ),
    );
    res.status(200).json({ ok: true });
    return;
  }

  res.status(200).json({ ok: true });

  for (const msg of events) {
    void handleIncomingMessage(msg).catch((err) => {
      console.error('[Webhook/Telegram] Error processing event:', err);
    });
  }
});
