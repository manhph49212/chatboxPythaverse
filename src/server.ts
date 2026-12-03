import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { getDatabaseInfo, initDatabase } from './db/database.js';
import { loadKnowledgeBase } from './ai/knowledge.js';
import { webhooksRouter, type RequestWithRawBody } from './routes/webhooks.js';
import { authRouter } from './routes/auth.js';
import { apiRouter } from './routes/api.js';
import { attachCurrentUser, ensureDefaultAdminUser, ensureSessionSecret } from './auth/auth.js';
import { HttpError } from './services/hitl.js';

function isAllowedOrigin(origin: string): boolean {
  if (!origin) return false;
  if (
    origin.startsWith('chrome-extension://') ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
    config.corsAllowedOrigins.includes(origin)
  ) {
    return true;
  }
  if (config.vercelUrl && origin === `https://${config.vercelUrl}`) {
    return true;
  }
  if (config.isServerless && /^https:\/\/[a-z0-9.-]+\.vercel\.app$/i.test(origin)) {
    return true;
  }
  return false;
}

export function buildExpressApp(options?: { dbPath?: string }) {
  let initPromise: Promise<void> | null = null;

  const ensureInitialized = () => {
    if (!initPromise) {
      initPromise = (async () => {
        await initDatabase(options?.dbPath);
        loadKnowledgeBase();
        await ensureSessionSecret();
        await ensureDefaultAdminUser();
      })().catch((err) => {
        initPromise = null;
        throw err;
      });
    }
    return initPromise;
  };

  const app = express();
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    const origin = req.header('origin') ?? '';
    if (isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Bridge-Key');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(
    express.json({
      limit: '4mb',
      verify: (req, _res, buf) => {
        (req as RequestWithRawBody).rawBody = buf;
      },
    }),
  );

  app.use((_req, _res, next) => {
    void ensureInitialized()
      .then(() => next())
      .catch(next);
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, uptimeSec: Math.round(process.uptime()), storage: getDatabaseInfo() });
  });

  app.use('/webhooks', webhooksRouter);
  app.use(attachCurrentUser);
  app.use('/api/auth', authRouter);
  app.use('/api', apiRouter);

  const publicDir = path.resolve(process.cwd(), 'public');
  app.use(express.static(publicDir));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.statusCode).json({ ok: false, error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    console.error('[Server] Unhandled error:', err);
    res.status(500).json({ ok: false, error: message });
  });

  return { app, ensureInitialized };
}

export async function createApp(options?: { dbPath?: string }) {
  const { app, ensureInitialized } = buildExpressApp(options);
  await ensureInitialized();
  return app;
}

const isMainEntry =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainEntry) {
  createApp()
    .then((runningApp) => {
      runningApp.listen(config.port, () => {
        console.log(`Pythaverse AIROC 2026 HITL Chatbox running at http://localhost:${config.port}`);
        console.log(
          `AI Engine: ${config.gemini.apiKey ? `Google Gemini (${config.gemini.model})` : 'Local Fallback Demo Mode (set GEMINI_API_KEY in .env for Gemini)'}`,
        );
      });
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

const app = buildExpressApp().app;
export default app;
