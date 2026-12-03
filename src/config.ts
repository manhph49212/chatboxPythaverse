import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

function toInt(val: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(val ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseList(val: string | undefined, fallback: string[]): string[] {
  if (!val) return fallback;
  const items = val
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : fallback;
}

export const config = {
  port: toInt(process.env.PORT, 3000),
  debounceMs: toInt(process.env.DEBOUNCE_MS, 4000),
  simulatorDebounceMs: toInt(process.env.SIMULATOR_DEBOUNCE_MS, 800),
  allowUnsignedWebhooks: process.env.ALLOW_UNSIGNED_WEBHOOKS === 'true',
  bridgeApiKey: (process.env.BRIDGE_API_KEY ?? '').trim(),
  corsAllowedOrigins: parseList(process.env.CORS_ALLOWED_ORIGINS, []),
  databaseUrl: (
    process.env.DATABASE_URL ??
    process.env.POSTGRES_URL ??
    process.env.POSTGRES_PRISMA_URL ??
    process.env.SUPABASE_DB_URL ??
    process.env.POSTGRES_URL_NON_POOLING ??
    ''
  ).trim(),
  databaseSsl: process.env.DATABASE_SSL !== 'false',
  isServerless: Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME),
  vercelUrl: (process.env.VERCEL_URL ?? '').trim(),
  auth: {
    enabled: process.env.AUTH_ENABLED !== 'false',
    sessionSecret: (process.env.SESSION_SECRET ?? '').trim(),
    adminUsername: (process.env.ADMIN_USERNAME ?? 'admin').trim(),
    adminPassword: (process.env.ADMIN_PASSWORD ?? 'pythaverse2026').trim(),
    adminDisplayName: (process.env.ADMIN_DISPLAY_NAME ?? 'Admin Pythaverse').trim(),
    sessionTtlHours: toInt(process.env.SESSION_TTL_HOURS, 72),
  },
  dataDir: process.env.VERCEL ? '/tmp/pythaverse-airoc-data' : path.resolve(process.cwd(), 'data'),
  dbPath: process.env.VERCEL
    ? '/tmp/pythaverse-airoc-data/chatbox.sqlite'
    : path.resolve(process.cwd(), 'data', 'chatbox.sqlite'),
  knowledgePath: path.resolve(process.cwd(), 'knowledge', 'airoc-2026-knowledge-base.md'),
  gemini: {
    apiKey: (process.env.GEMINI_API_KEY ?? '').trim(),
    model: (process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite').trim(),
    fallbackModels: parseList(process.env.GEMINI_FALLBACK_MODELS, [
      'gemini-3.5-flash',
      'gemini-3.1-flash-lite',
      'gemini-flash-lite-latest',
    ]),
    useContextCache: process.env.GEMINI_USE_CONTEXT_CACHE === 'true',
  },
  metaAppSecret: (process.env.META_APP_SECRET ?? '').trim(),
  messenger: {
    verifyToken: (process.env.MESSENGER_VERIFY_TOKEN ?? 'pythaverse_verify_token').trim(),
    pageAccessToken: (process.env.MESSENGER_PAGE_ACCESS_TOKEN ?? '').trim(),
  },
  whatsapp: {
    verifyToken: (process.env.WHATSAPP_VERIFY_TOKEN ?? 'pythaverse_wa_verify_token').trim(),
    accessToken: (process.env.WHATSAPP_ACCESS_TOKEN ?? '').trim(),
    phoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID ?? '').trim(),
  },
  telegram: {
    botToken: (process.env.TELEGRAM_BOT_TOKEN ?? '').trim(),
    webhookSecret: (process.env.TELEGRAM_WEBHOOK_SECRET ?? '').trim(),
  },
} as const;
