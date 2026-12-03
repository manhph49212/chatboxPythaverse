-- Pythaverse AIROC 2026 HITL Chatbox — Supabase (PostgreSQL) Schema
-- Hệ thống tự động tạo các bảng này khi khởi động nếu chưa tồn tại,
-- hoặc bạn có thể dán chạy trực tiếp trong Supabase -> SQL Editor.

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
