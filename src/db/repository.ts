import type { SqlValue } from 'sql.js';
import { getDb, persistDatabase } from './database.js';
import type {
  ApprovedFaqRecord,
  BridgeOutboxItem,
  BridgeOutboxStatus,
  ChannelType,
  Citation,
  ConfidenceLevel,
  ConversationRecord,
  DraftRecord,
  DraftStatus,
  MessageDirection,
  MessageRecord,
  PlatformType,
  PublicUser,
  SenderType,
  UserRecord,
  UserRole,
} from '../types.js';

function queryAll(sql: string, params: SqlValue[] = []): Record<string, unknown>[] {
  const db = getDb();
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows: Record<string, unknown>[] = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function queryOne(sql: string, params: SqlValue[] = []): Record<string, unknown> | null {
  const rows = queryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

function execute(sql: string, params: SqlValue[] = []): { lastInsertId: number; changes: number } {
  const db = getDb();
  db.run(sql, params);
  const idRow = queryOne('SELECT last_insert_rowid() AS id, changes() AS changes');
  persistDatabase();
  return {
    lastInsertId: Number(idRow?.id ?? 0),
    changes: Number(idRow?.changes ?? 0),
  };
}

function mapConversation(row: Record<string, unknown>): ConversationRecord {
  return {
    id: Number(row.id),
    channel: row.channel as ChannelType,
    externalUserId: String(row.external_user_id),
    displayName: String(row.display_name),
    simulatedChannel: (row.simulated_channel as ConversationRecord['simulatedChannel']) ?? null,
    threadUrl: row.thread_url ? String(row.thread_url) : null,
    lastInboundAt: row.last_inbound_at ? String(row.last_inbound_at) : null,
    lastMessagePreview: row.last_message_preview ? String(row.last_message_preview) : null,
    unreadCount: Number(row.unread_count ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    pendingDraftCount: row.pending_draft_count !== undefined ? Number(row.pending_draft_count) : undefined,
  };
}

function mapOutboxItem(row: Record<string, unknown>): BridgeOutboxItem {
  return {
    id: Number(row.id),
    conversationId: Number(row.conversation_id),
    draftId: row.draft_id !== null && row.draft_id !== undefined ? Number(row.draft_id) : null,
    platform: row.platform as PlatformType,
    externalUserId: String(row.external_user_id),
    displayName: String(row.display_name),
    threadUrl: row.thread_url ? String(row.thread_url) : null,
    text: String(row.text),
    status: row.status as BridgeOutboxStatus,
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    deliveredAt: row.delivered_at ? String(row.delivered_at) : null,
  };
}

function mapMessage(row: Record<string, unknown>): MessageRecord {
  let metadata: Record<string, unknown> | null = null;
  if (typeof row.metadata_json === 'string' && row.metadata_json.length > 0) {
    try {
      metadata = JSON.parse(row.metadata_json) as Record<string, unknown>;
    } catch {
      metadata = null;
    }
  }
  return {
    id: Number(row.id),
    conversationId: Number(row.conversation_id),
    direction: row.direction as MessageDirection,
    senderType: row.sender_type as SenderType,
    text: String(row.text),
    externalMessageId: row.external_message_id ? String(row.external_message_id) : null,
    metadata,
    createdAt: String(row.created_at),
  };
}

function mapDraft(row: Record<string, unknown>): DraftRecord {
  let citations: Citation[] = [];
  if (typeof row.citations_json === 'string' && row.citations_json.length > 0) {
    try {
      citations = JSON.parse(row.citations_json) as Citation[];
    } catch {
      citations = [];
    }
  }
  return {
    id: Number(row.id),
    conversationId: Number(row.conversation_id),
    triggerMessageId: row.trigger_message_id !== null && row.trigger_message_id !== undefined
      ? Number(row.trigger_message_id)
      : null,
    draftText: String(row.draft_text),
    finalText: row.final_text ? String(row.final_text) : null,
    citations,
    confidence: (row.confidence as ConfidenceLevel) ?? 'medium',
    needsHumanAttention: Boolean(Number(row.needs_human_attention ?? 0)),
    attentionReason: row.attention_reason ? String(row.attention_reason) : null,
    detectedLanguage: (row.detected_language === 'en' ? 'en' : 'vi'),
    aiEngine: (row.ai_engine === 'local-fallback' ? 'local-fallback' : 'gemini'),
    status: row.status as DraftStatus,
    reviewerName: row.reviewer_name ? String(row.reviewer_name) : null,
    reviewerNote: row.reviewer_note ? String(row.reviewer_note) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    sentAt: row.sent_at ? String(row.sent_at) : null,
  };
}

function mapFaq(row: Record<string, unknown>): ApprovedFaqRecord {
  return {
    id: Number(row.id),
    question: String(row.question),
    answer: String(row.answer),
    sourceDraftId: row.source_draft_id !== null && row.source_draft_id !== undefined
      ? Number(row.source_draft_id)
      : null,
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
  };
}

function mapUser(row: Record<string, unknown>): UserRecord {
  return {
    id: Number(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    role: row.role === 'admin' ? 'admin' : 'reviewer',
    passwordHash: String(row.password_hash),
    active: Boolean(Number(row.active ?? 1)),
    createdAt: String(row.created_at),
  };
}

export function toPublicUser(u: UserRecord): PublicUser {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    active: u.active,
    createdAt: u.createdAt,
  };
}

export const repository = {
  findMessageByExternalId(externalMessageId: string): MessageRecord | null {
    const row = queryOne('SELECT * FROM messages WHERE external_message_id = ?', [externalMessageId]);
    return row ? mapMessage(row) : null;
  },

  upsertConversation(input: {
    channel: ChannelType;
    externalUserId: string;
    displayName: string;
    simulatedChannel?: PlatformType | null;
    threadUrl?: string | null;
    inboundAt?: string | null;
    preview?: string;
    incrementUnread?: boolean;
  }): ConversationRecord {
    const now = new Date().toISOString();
    const existing = queryOne(
      'SELECT * FROM conversations WHERE channel = ? AND external_user_id = ?',
      [input.channel, input.externalUserId],
    );

    if (existing) {
      const nextDisplayName =
        input.displayName && !input.displayName.startsWith('User ') && !input.displayName.startsWith('Khách ')
          ? input.displayName
          : String(existing.display_name);
      const nextUnread = input.incrementUnread
        ? Number(existing.unread_count ?? 0) + 1
        : Number(existing.unread_count ?? 0);
      execute(
        `UPDATE conversations
         SET display_name = ?,
             simulated_channel = COALESCE(?, simulated_channel),
             thread_url = COALESCE(?, thread_url),
             last_inbound_at = COALESCE(?, last_inbound_at),
             last_message_preview = COALESCE(?, last_message_preview),
             unread_count = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          nextDisplayName,
          input.simulatedChannel ?? null,
          input.threadUrl ?? null,
          input.inboundAt ?? null,
          input.preview ?? null,
          nextUnread,
          now,
          Number(existing.id),
        ],
      );
      return this.getConversationById(Number(existing.id))!;
    }

    const res = execute(
      `INSERT INTO conversations (
        channel, external_user_id, display_name, simulated_channel, thread_url,
        last_inbound_at, last_message_preview, unread_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.channel,
        input.externalUserId,
        input.displayName || `${input.channel}:${input.externalUserId}`,
        input.simulatedChannel ?? null,
        input.threadUrl ?? null,
        input.inboundAt ?? null,
        input.preview ?? null,
        input.incrementUnread ? 1 : 0,
        now,
        now,
      ],
    );
    return this.getConversationById(res.lastInsertId)!;
  },

  getConversationById(id: number): ConversationRecord | null {
    const row = queryOne(
      `SELECT c.*,
              (SELECT COUNT(*) FROM drafts d WHERE d.conversation_id = c.id AND d.status = 'pending') AS pending_draft_count
       FROM conversations c
       WHERE c.id = ?`,
      [id],
    );
    return row ? mapConversation(row) : null;
  },

  listConversations(filters?: { channel?: string; status?: string; search?: string }): ConversationRecord[] {
    const clauses: string[] = [];
    const params: SqlValue[] = [];

    if (filters?.channel && filters.channel !== 'all') {
      clauses.push('(c.channel = ? OR (c.channel IN (\'simulator\', \'extension\') AND c.simulated_channel = ?))');
      params.push(filters.channel, filters.channel);
    }

    if (filters?.status === 'pending') {
      clauses.push(`EXISTS (SELECT 1 FROM drafts d WHERE d.conversation_id = c.id AND d.status = 'pending')`);
    } else if (filters?.status === 'sent') {
      clauses.push(`EXISTS (SELECT 1 FROM drafts d WHERE d.conversation_id = c.id AND d.status IN ('approved', 'edited_and_sent'))`);
    }

    if (filters?.search && filters.search.trim().length > 0) {
      const q = `%${filters.search.trim()}%`;
      clauses.push('(c.display_name LIKE ? OR c.external_user_id LIKE ? OR c.last_message_preview LIKE ?)');
      params.push(q, q, q);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = queryAll(
      `SELECT c.*,
              (SELECT COUNT(*) FROM drafts d WHERE d.conversation_id = c.id AND d.status = 'pending') AS pending_draft_count
       FROM conversations c
       ${whereSql}
       ORDER BY (CASE WHEN pending_draft_count > 0 THEN 1 ELSE 0 END) DESC, c.updated_at DESC, c.id DESC`,
      params,
    );
    return rows.map(mapConversation);
  },

  markConversationRead(conversationId: number): void {
    execute('UPDATE conversations SET unread_count = 0 WHERE id = ?', [conversationId]);
  },

  insertMessage(input: {
    conversationId: number;
    direction: MessageDirection;
    senderType: SenderType;
    text: string;
    externalMessageId?: string | null;
    metadata?: Record<string, unknown> | null;
    createdAt?: string;
  }): MessageRecord {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const res = execute(
      `INSERT INTO messages (
        conversation_id, direction, sender_type, text, external_message_id, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        input.conversationId,
        input.direction,
        input.senderType,
        input.text,
        input.externalMessageId ?? null,
        input.metadata ? JSON.stringify(input.metadata) : null,
        createdAt,
      ],
    );
    execute(
      'UPDATE conversations SET last_message_preview = ?, updated_at = ? WHERE id = ?',
      [input.text.slice(0, 140), createdAt, input.conversationId],
    );
    const row = queryOne('SELECT * FROM messages WHERE id = ?', [res.lastInsertId]);
    return mapMessage(row!);
  },

  listMessages(conversationId: number, limit = 100): MessageRecord[] {
    const rows = queryAll(
      `SELECT * FROM (
        SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?
      ) sub ORDER BY id ASC`,
      [conversationId, limit],
    );
    return rows.map(mapMessage);
  },

  getLatestInboundMessage(conversationId: number): MessageRecord | null {
    const row = queryOne(
      `SELECT * FROM messages
       WHERE conversation_id = ? AND direction = 'inbound'
       ORDER BY id DESC LIMIT 1`,
      [conversationId],
    );
    return row ? mapMessage(row) : null;
  },

  markPendingDraftsStatus(
    conversationId: number,
    nextStatus: 'outdated' | 'cancelled_by_native_reply',
    note?: string,
  ): DraftRecord[] {
    const pendingRows = queryAll(
      `SELECT * FROM drafts WHERE conversation_id = ? AND status = 'pending'`,
      [conversationId],
    );
    if (pendingRows.length === 0) return [];
    const now = new Date().toISOString();
    execute(
      `UPDATE drafts
       SET status = ?, reviewer_note = COALESCE(?, reviewer_note), updated_at = ?
       WHERE conversation_id = ? AND status = 'pending'`,
      [nextStatus, note ?? null, now, conversationId],
    );
    return pendingRows.map((r) => this.getDraftById(Number(r.id))!).filter(Boolean);
  },

  createDraft(input: {
    conversationId: number;
    triggerMessageId: number | null;
    draftText: string;
    citations: Citation[];
    confidence: ConfidenceLevel;
    needsHumanAttention: boolean;
    attentionReason: string | null;
    detectedLanguage: 'vi' | 'en';
    aiEngine: 'gemini' | 'local-fallback';
    status?: DraftStatus;
  }): DraftRecord {
    const now = new Date().toISOString();
    const res = execute(
      `INSERT INTO drafts (
        conversation_id, trigger_message_id, draft_text, citations_json,
        confidence, needs_human_attention, attention_reason, detected_language,
        ai_engine, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.conversationId,
        input.triggerMessageId,
        input.draftText,
        JSON.stringify(input.citations),
        input.confidence,
        input.needsHumanAttention ? 1 : 0,
        input.attentionReason,
        input.detectedLanguage,
        input.aiEngine,
        input.status ?? 'pending',
        now,
        now,
      ],
    );
    execute('UPDATE conversations SET updated_at = ? WHERE id = ?', [now, input.conversationId]);
    return this.getDraftById(res.lastInsertId)!;
  },

  getDraftById(id: number): DraftRecord | null {
    const row = queryOne('SELECT * FROM drafts WHERE id = ?', [id]);
    return row ? mapDraft(row) : null;
  },

  listDrafts(conversationId: number, limit = 25): DraftRecord[] {
    const rows = queryAll(
      'SELECT * FROM drafts WHERE conversation_id = ? ORDER BY id DESC LIMIT ?',
      [conversationId, limit],
    );
    return rows.map(mapDraft);
  },

  updateDraftOutcome(
    draftId: number,
    input: {
      status: DraftStatus;
      finalText?: string | null;
      reviewerName?: string | null;
      reviewerNote?: string | null;
      sentAt?: string | null;
    },
  ): DraftRecord | null {
    const now = new Date().toISOString();
    execute(
      `UPDATE drafts
       SET status = ?,
           final_text = COALESCE(?, final_text),
           reviewer_name = COALESCE(?, reviewer_name),
           reviewer_note = COALESCE(?, reviewer_note),
           sent_at = COALESCE(?, sent_at),
           updated_at = ?
       WHERE id = ?`,
      [
        input.status,
        input.finalText ?? null,
        input.reviewerName ?? null,
        input.reviewerNote ?? null,
        input.sentAt ?? null,
        now,
        draftId,
      ],
    );
    return this.getDraftById(draftId);
  },

  getStats(): { pendingDrafts: number; sentToday: number; totalConversations: number; faqCount: number } {
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const pendingRow = queryOne(`SELECT COUNT(*) AS cnt FROM drafts WHERE status = 'pending'`);
    const sentRow = queryOne(
      `SELECT COUNT(*) AS cnt FROM drafts WHERE status IN ('approved', 'edited_and_sent') AND sent_at LIKE ?`,
      [`${todayPrefix}%`],
    );
    const convRow = queryOne('SELECT COUNT(*) AS cnt FROM conversations');
    const faqRow = queryOne('SELECT COUNT(*) AS cnt FROM approved_faqs');
    return {
      pendingDrafts: Number(pendingRow?.cnt ?? 0),
      sentToday: Number(sentRow?.cnt ?? 0),
      totalConversations: Number(convRow?.cnt ?? 0),
      faqCount: Number(faqRow?.cnt ?? 0),
    };
  },

  listFaqs(): ApprovedFaqRecord[] {
    const rows = queryAll('SELECT * FROM approved_faqs ORDER BY id DESC');
    return rows.map(mapFaq);
  },

  createFaq(input: {
    question: string;
    answer: string;
    sourceDraftId?: number | null;
    createdBy?: string | null;
  }): ApprovedFaqRecord {
    const now = new Date().toISOString();
    const res = execute(
      `INSERT INTO approved_faqs (question, answer, source_draft_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [input.question.trim(), input.answer.trim(), input.sourceDraftId ?? null, input.createdBy ?? null, now],
    );
    const row = queryOne('SELECT * FROM approved_faqs WHERE id = ?', [res.lastInsertId]);
    return mapFaq(row!);
  },

  deleteFaq(id: number): boolean {
    const res = execute('DELETE FROM approved_faqs WHERE id = ?', [id]);
    return res.changes > 0;
  },

  enqueueBridgeOutbox(input: {
    conversationId: number;
    draftId?: number | null;
    platform: PlatformType;
    externalUserId: string;
    displayName: string;
    threadUrl?: string | null;
    text: string;
  }): BridgeOutboxItem {
    const now = new Date().toISOString();
    const res = execute(
      `INSERT INTO bridge_outbox (
        conversation_id, draft_id, platform, external_user_id, display_name,
        thread_url, text, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
      [
        input.conversationId,
        input.draftId ?? null,
        input.platform,
        input.externalUserId,
        input.displayName,
        input.threadUrl ?? null,
        input.text,
        now,
        now,
      ],
    );
    return this.getBridgeOutboxById(res.lastInsertId)!;
  },

  getBridgeOutboxById(id: number): BridgeOutboxItem | null {
    const row = queryOne('SELECT * FROM bridge_outbox WHERE id = ?', [id]);
    return row ? mapOutboxItem(row) : null;
  },

  listBridgeOutbox(status?: BridgeOutboxStatus, platform?: string): BridgeOutboxItem[] {
    const clauses: string[] = [];
    const params: SqlValue[] = [];
    if (status) {
      clauses.push('status = ?');
      params.push(status);
    }
    if (platform) {
      clauses.push('platform = ?');
      params.push(platform);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = queryAll(`SELECT * FROM bridge_outbox ${whereSql} ORDER BY id ASC`, params);
    return rows.map(mapOutboxItem);
  },

  updateBridgeOutboxStatus(
    id: number,
    status: BridgeOutboxStatus,
    errorMessage?: string | null,
  ): BridgeOutboxItem | null {
    const now = new Date().toISOString();
    const deliveredAt = status === 'sent' || status === 'filled' ? now : null;
    execute(
      `UPDATE bridge_outbox
       SET status = ?,
           error_message = ?,
           delivered_at = COALESCE(?, delivered_at),
           updated_at = ?
       WHERE id = ?`,
      [status, errorMessage ?? null, deliveredAt, now, id],
    );

    const item = this.getBridgeOutboxById(id);
    if (item) {
      // Also update deliveryStatus on the matching outbound message metadata
      const msgRows = queryAll(
        `SELECT * FROM messages WHERE conversation_id = ? AND direction = 'outbound' ORDER BY id DESC LIMIT 15`,
        [item.conversationId],
      );
      for (const r of msgRows) {
        if (typeof r.metadata_json !== 'string') continue;
        try {
          const meta = JSON.parse(r.metadata_json) as Record<string, unknown>;
          if (Number(meta.outboxId) === id) {
            meta.deliveryStatus = status;
            if (errorMessage) meta.deliveryError = errorMessage;
            execute('UPDATE messages SET metadata_json = ? WHERE id = ?', [
              JSON.stringify(meta),
              Number(r.id),
            ]);
            break;
          }
        } catch {
          // ignore invalid json
        }
      }
    }
    return item;
  },

  countUsers(): number {
    const row = queryOne('SELECT COUNT(*) AS cnt FROM users');
    return Number(row?.cnt ?? 0);
  },

  findUserByUsername(username: string): UserRecord | null {
    const row = queryOne('SELECT * FROM users WHERE LOWER(username) = LOWER(?)', [username.trim()]);
    return row ? mapUser(row) : null;
  },

  findUserById(id: number): UserRecord | null {
    const row = queryOne('SELECT * FROM users WHERE id = ?', [id]);
    return row ? mapUser(row) : null;
  },

  listUsers(): PublicUser[] {
    const rows = queryAll('SELECT * FROM users ORDER BY id ASC');
    return rows.map((r) => toPublicUser(mapUser(r)));
  },

  createUser(input: {
    username: string;
    displayName: string;
    role: UserRole;
    passwordHash: string;
  }): PublicUser {
    const now = new Date().toISOString();
    const res = execute(
      `INSERT INTO users (username, display_name, role, password_hash, active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`,
      [input.username.trim().toLowerCase(), input.displayName.trim(), input.role, input.passwordHash, now],
    );
    return toPublicUser(this.findUserById(res.lastInsertId)!);
  },

  updateUserPassword(id: number, passwordHash: string): boolean {
    const res = execute('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, id]);
    return res.changes > 0;
  },

  deleteUser(id: number): boolean {
    const res = execute('DELETE FROM users WHERE id = ?', [id]);
    return res.changes > 0;
  },
};
