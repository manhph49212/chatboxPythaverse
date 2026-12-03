import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import type { Database as SqlJsDatabase, SqlJsStatic, SqlValue } from 'sql.js';
import { config } from '../config.js';

export type DbParam = string | number | Uint8Array | null;
export type DatabaseMode = 'supabase-postgres' | 'sqlite-local' | 'sqlite-ephemeral';

let sqlModulePromise: Promise<SqlJsStatic> | null = null;
let sqliteDb: SqlJsDatabase | null = null;
let pgPool: Pool | null = null;
let currentDbPath: string = config.dbPath;
let activeMode: DatabaseMode = 'sqlite-local';
let initPromise: Promise<void> | null = null;

async function getSqlModule(): Promise<SqlJsStatic> {
  if (!sqlModulePromise) {
    sqlModulePromise = (async () => {
      const mod = await import('sql.js');
      return mod.default();
    })();
  }
  return sqlModulePromise;
}

const SQLITE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  external_user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  simulated_channel TEXT,
  thread_url TEXT,
  profile_json TEXT,
  last_inbound_at TEXT,
  last_message_preview TEXT,
  unread_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(channel, external_user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  direction TEXT NOT NULL,
  sender_type TEXT NOT NULL,
  text TEXT NOT NULL,
  external_message_id TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_ext_id
  ON messages(external_message_id)
  WHERE external_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_conv_created
  ON messages(conversation_id, created_at, id);

CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  trigger_message_id INTEGER,
  draft_text TEXT NOT NULL,
  final_text TEXT,
  citations_json TEXT NOT NULL,
  suggested_media_ids_json TEXT,
  confidence TEXT NOT NULL,
  needs_human_attention INTEGER NOT NULL DEFAULT 0,
  attention_reason TEXT,
  detected_language TEXT NOT NULL DEFAULT 'vi',
  ai_engine TEXT NOT NULL DEFAULT 'gemini',
  status TEXT NOT NULL DEFAULT 'pending',
  reviewer_name TEXT,
  reviewer_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT,
  FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_drafts_conv_status
  ON drafts(conversation_id, status, id);

CREATE TABLE IF NOT EXISTS approved_faqs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  source_draft_id INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bridge_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  draft_id INTEGER,
  platform TEXT NOT NULL,
  external_user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  thread_url TEXT,
  text TEXT NOT NULL,
  media_ids_json TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivered_at TEXT,
  FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_bridge_outbox_status
  ON bridge_outbox(status, id);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'reviewer',
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_kv (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  expires_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS media_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Khác',
  tags TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL,
  data_base64 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_assets_category
  ON media_assets(category, id);

CREATE TABLE IF NOT EXISTS knowledge_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Cập nhật mới nhất',
  source_filename TEXT,
  content TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_knowledge_docs_active
  ON knowledge_documents(is_active, priority, id);
`;

const POSTGRES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS conversations (
  id BIGSERIAL PRIMARY KEY,
  channel TEXT NOT NULL,
  external_user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  simulated_channel TEXT,
  thread_url TEXT,
  profile_json TEXT,
  last_inbound_at TEXT,
  last_message_preview TEXT,
  unread_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(channel, external_user_id)
);

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS thread_url TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS profile_json TEXT;

CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  sender_type TEXT NOT NULL,
  text TEXT NOT NULL,
  external_message_id TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_ext_id
  ON messages(external_message_id)
  WHERE external_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_conv_created
  ON messages(conversation_id, created_at, id);

CREATE TABLE IF NOT EXISTS drafts (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  trigger_message_id BIGINT,
  draft_text TEXT NOT NULL,
  final_text TEXT,
  citations_json TEXT NOT NULL,
  suggested_media_ids_json TEXT,
  confidence TEXT NOT NULL,
  needs_human_attention INTEGER NOT NULL DEFAULT 0,
  attention_reason TEXT,
  detected_language TEXT NOT NULL DEFAULT 'vi',
  ai_engine TEXT NOT NULL DEFAULT 'gemini',
  status TEXT NOT NULL DEFAULT 'pending',
  reviewer_name TEXT,
  reviewer_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_drafts_conv_status
  ON drafts(conversation_id, status, id);

CREATE TABLE IF NOT EXISTS approved_faqs (
  id BIGSERIAL PRIMARY KEY,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  source_draft_id BIGINT,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bridge_outbox (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  draft_id BIGINT,
  platform TEXT NOT NULL,
  external_user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  thread_url TEXT,
  text TEXT NOT NULL,
  media_ids_json TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivered_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_bridge_outbox_status
  ON bridge_outbox(status, id);

CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'reviewer',
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_kv (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  expires_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS media_assets (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Khác',
  tags TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL,
  data_base64 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_assets_category
  ON media_assets(category, id);

CREATE TABLE IF NOT EXISTS knowledge_documents (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Cập nhật mới nhất',
  source_filename TEXT,
  content TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_knowledge_docs_active
  ON knowledge_documents(is_active, priority, id);

ALTER TABLE drafts ADD COLUMN IF NOT EXISTS suggested_media_ids_json TEXT;
ALTER TABLE bridge_outbox ADD COLUMN IF NOT EXISTS media_ids_json TEXT;
`;

function shouldUseSsl(connectionString: string, databaseSsl = config.databaseSsl): boolean {
  if (!databaseSsl) return false;
  if (/localhost|127\.0\.0\.1/i.test(connectionString)) return false;
  return true;
}

export function preparePgConnectionConfig(
  rawUrl: string,
  databaseSsl = config.databaseSsl,
): { connectionString: string; ssl: { rejectUnauthorized: false } | undefined } {
  const useSsl = shouldUseSsl(rawUrl, databaseSsl);
  let connectionString = rawUrl.trim();
  if (useSsl) {
    try {
      const parsed = new URL(connectionString);
      parsed.searchParams.delete('sslmode');
      parsed.searchParams.delete('uselibpqcompat');
      connectionString = parsed.toString();
    } catch {
      // Keep original connectionString if URL parsing fails
    }
  }
  return {
    connectionString,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
  };
}

/**
 * Converts SQLite-style `?` positional placeholders outside single-quoted literals
 * into PostgreSQL `$1, $2, ...` placeholders.
 */
export function convertPlaceholdersToPg(sql: string): string {
  let out = '';
  let idx = 0;
  let inSingleQuote = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "'";
        i += 1;
      } else {
        inSingleQuote = !inSingleQuote;
      }
      continue;
    }
    if (ch === '?' && !inSingleQuote) {
      idx += 1;
      out += `$${idx}`;
      continue;
    }
    out += ch;
  }
  return out;
}

function ensureColumn(db: SqlJsDatabase, table: string, column: string, definition: string): void {
  const stmt = db.prepare(`PRAGMA table_info(${table});`);
  const cols = new Set<string>();
  while (stmt.step()) {
    const row = stmt.getAsObject();
    if (typeof row.name === 'string') {
      cols.add(row.name);
    }
  }
  stmt.free();
  if (!cols.has(column)) {
    db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

export async function initDatabase(customDbPath?: string): Promise<void> {
  const usePostgres = !customDbPath && Boolean(config.databaseUrl);

  if (usePostgres) {
    if (pgPool && activeMode === 'supabase-postgres') {
      return;
    }
    if (initPromise) {
      return initPromise;
    }
    initPromise = (async () => {
      const pgConfig = preparePgConnectionConfig(config.databaseUrl, config.databaseSsl);
      const pool = new Pool({
        connectionString: pgConfig.connectionString,
        max: config.isServerless ? 3 : 10,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 10_000,
        ssl: pgConfig.ssl,
      });
      await pool.query(POSTGRES_SCHEMA_SQL);
      pgPool = pool;
      activeMode = 'supabase-postgres';
    })();
    try {
      await initPromise;
    } catch (err) {
      initPromise = null;
      throw err;
    }
    return;
  }

  if (!customDbPath && config.isServerless) {
    throw new Error(
      'Chưa cấu hình DATABASE_URL (hoặc POSTGRES_URL) trên Vercel. Hãy vào Vercel → Settings → Environment Variables, thêm DATABASE_URL là chuỗi Supabase Transaction pooler (cổng 6543) rồi bấm Redeploy.',
    );
  }

  const targetPath = customDbPath ?? config.dbPath;
  if (sqliteDb && currentDbPath === targetPath && activeMode !== 'supabase-postgres') {
    return;
  }
  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    currentDbPath = targetPath;
    const SQL = await getSqlModule();

    if (currentDbPath !== ':memory:' && fs.existsSync(currentDbPath)) {
      const fileBuffer = fs.readFileSync(currentDbPath);
      sqliteDb = new SQL.Database(fileBuffer);
    } else {
      sqliteDb = new SQL.Database();
    }

    sqliteDb.run('PRAGMA foreign_keys = ON;');
    sqliteDb.run(SQLITE_SCHEMA_SQL);
    ensureColumn(sqliteDb, 'conversations', 'thread_url', 'TEXT');
    ensureColumn(sqliteDb, 'conversations', 'profile_json', 'TEXT');
    ensureColumn(sqliteDb, 'drafts', 'suggested_media_ids_json', 'TEXT');
    ensureColumn(sqliteDb, 'bridge_outbox', 'media_ids_json', 'TEXT');
    activeMode = currentDbPath === ':memory:' || config.isServerless ? 'sqlite-ephemeral' : 'sqlite-local';
    persistDatabase();
  })();

  try {
    await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

export function getDatabaseInfo(): { mode: DatabaseMode; persistent: boolean; label: string } {
  if (activeMode === 'supabase-postgres') {
    return { mode: 'supabase-postgres', persistent: true, label: 'Supabase (PostgreSQL)' };
  }
  if (activeMode === 'sqlite-ephemeral') {
    return { mode: 'sqlite-ephemeral', persistent: false, label: 'SQLite tạm thời (/tmp hoặc memory)' };
  }
  return { mode: 'sqlite-local', persistent: true, label: 'SQLite cục bộ' };
}

export function persistDatabase(): void {
  if (!sqliteDb || currentDbPath === ':memory:') {
    return;
  }
  try {
    const dir = path.dirname(currentDbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const data = sqliteDb.export();
    const tmpPath = `${currentDbPath}.tmp`;
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, currentDbPath);
  } catch (err) {
    console.warn('[DB] Unable to persist SQLite file:', err);
  }
}

export async function dbQueryAll(sql: string, params: DbParam[] = []): Promise<Record<string, unknown>[]> {
  if (pgPool) {
    const res = await pgPool.query(convertPlaceholdersToPg(sql), params);
    return res.rows as Record<string, unknown>[];
  }
  if (!sqliteDb) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  const stmt = sqliteDb.prepare(sql);
  stmt.bind(params as SqlValue[]);
  const rows: Record<string, unknown>[] = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

export async function dbQueryOne(sql: string, params: DbParam[] = []): Promise<Record<string, unknown> | null> {
  const rows = await dbQueryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export async function dbExecute(sql: string, params: DbParam[] = []): Promise<{ changes: number }> {
  if (pgPool) {
    const res = await pgPool.query(convertPlaceholdersToPg(sql), params);
    return { changes: res.rowCount ?? 0 };
  }
  if (!sqliteDb) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  sqliteDb.run(sql, params as SqlValue[]);
  const row = await dbQueryOne('SELECT changes() AS changes');
  persistDatabase();
  return { changes: Number(row?.changes ?? 0) };
}

export async function dbInsert(sql: string, params: DbParam[] = []): Promise<number> {
  if (pgPool) {
    const pgSql = convertPlaceholdersToPg(sql.trim().replace(/;$/, ''));
    const withReturning = /\bRETURNING\b/i.test(pgSql) ? pgSql : `${pgSql} RETURNING id`;
    const res = await pgPool.query(withReturning, params);
    return Number((res.rows[0] as { id?: unknown } | undefined)?.id ?? 0);
  }
  if (!sqliteDb) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  sqliteDb.run(sql, params as SqlValue[]);
  const row = await dbQueryOne('SELECT last_insert_rowid() AS id');
  persistDatabase();
  return Number(row?.id ?? 0);
}

export async function closeDatabase(): Promise<void> {
  initPromise = null;
  if (pgPool) {
    const pool = pgPool;
    pgPool = null;
    await pool.end();
  }
  if (sqliteDb) {
    persistDatabase();
    sqliteDb.close();
    sqliteDb = null;
  }
}
