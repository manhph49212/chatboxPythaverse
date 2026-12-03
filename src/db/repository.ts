import { dbExecute, dbInsert, dbQueryAll, dbQueryOne, type DbParam } from './database.js';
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
  IncomingImagePayload,
  KnowledgeDocumentRecord,
  MediaAssetRecord,
  MediaAssetWithData,
  MessageDirection,
  MessageRecord,
  ParentProfile,
  PlatformType,
  PublicUser,
  SenderType,
  UserRecord,
  UserRole,
} from '../types.js';

function parseParentProfile(raw: unknown): ParentProfile | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  try {
    const parsed = JSON.parse(raw) as ParentProfile;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function mergeParentProfile(
  existing: ParentProfile | null | undefined,
  incoming: ParentProfile | null | undefined,
  overwrite = false,
): ParentProfile | null {
  const keys: Array<keyof ParentProfile> = [
    'parentName',
    'age',
    'hometown',
    'childAge',
    'phone',
    'email',
    'profileUrl',
    'notes',
  ];
  const merged: ParentProfile = {};
  for (const k of keys) {
    const prevVal = typeof existing?.[k] === 'string' ? existing[k]!.trim() : '';
    const nextVal = typeof incoming?.[k] === 'string' ? incoming[k]!.trim() : '';
    if (overwrite) {
      if (nextVal) {
        merged[k] = nextVal;
      }
    } else {
      const val = k === 'profileUrl' ? nextVal || prevVal : prevVal || nextVal;
      if (val) {
        merged[k] = val;
      }
    }
  }
  return Object.keys(merged).length > 0 ? merged : null;
}

function isPlaceholderDisplayName(name: string): boolean {
  const s = name.trim();
  return !s || s.startsWith('User ') || s.startsWith('Khách ') || s.startsWith('Phụ huynh (');
}

function mapConversation(row: Record<string, unknown>): ConversationRecord {
  return {
    id: Number(row.id),
    channel: row.channel as ChannelType,
    externalUserId: String(row.external_user_id),
    displayName: String(row.display_name),
    simulatedChannel: (row.simulated_channel as ConversationRecord['simulatedChannel']) ?? null,
    threadUrl: row.thread_url ? String(row.thread_url) : null,
    parentProfile: parseParentProfile(row.profile_json),
    lastInboundAt: row.last_inbound_at ? String(row.last_inbound_at) : null,
    lastMessagePreview: row.last_message_preview ? String(row.last_message_preview) : null,
    unreadCount: Number(row.unread_count ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    pendingDraftCount: row.pending_draft_count !== undefined ? Number(row.pending_draft_count) : undefined,
  };
}

function parseIdArray(raw: unknown): number[] {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
  } catch {
    return [];
  }
}

function mapMediaAsset(row: Record<string, unknown>): MediaAssetRecord {
  const id = Number(row.id);
  return {
    id,
    name: String(row.name),
    category: String(row.category || 'Khác'),
    tags: String(row.tags || ''),
    description: String(row.description || ''),
    mimeType: String(row.mime_type || 'image/jpeg'),
    sizeBytes: Number(row.size_bytes ?? 0),
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
    url: `/api/media/${id}/raw`,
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
    mediaIds: parseIdArray(row.media_ids_json),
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
    triggerMessageId:
      row.trigger_message_id !== null && row.trigger_message_id !== undefined
        ? Number(row.trigger_message_id)
        : null,
    draftText: String(row.draft_text),
    finalText: row.final_text ? String(row.final_text) : null,
    citations,
    suggestedMediaIds: parseIdArray(row.suggested_media_ids_json),
    confidence: (row.confidence as ConfidenceLevel) ?? 'medium',
    needsHumanAttention: Boolean(Number(row.needs_human_attention ?? 0)),
    attentionReason: row.attention_reason ? String(row.attention_reason) : null,
    detectedLanguage: row.detected_language === 'en' ? 'en' : 'vi',
    aiEngine: row.ai_engine === 'local-fallback' ? 'local-fallback' : 'gemini',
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
    sourceDraftId:
      row.source_draft_id !== null && row.source_draft_id !== undefined
        ? Number(row.source_draft_id)
        : null,
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
  };
}

function mapKnowledgeDocument(row: Record<string, unknown>): KnowledgeDocumentRecord {
  const content = String(row.content ?? '');
  return {
    id: Number(row.id),
    title: String(row.title),
    category: String(row.category ?? 'Cập nhật mới nhất'),
    sourceFilename: row.source_filename ? String(row.source_filename) : null,
    content,
    charCount: content.length,
    priority: Number(row.priority ?? 100),
    isActive: Boolean(Number(row.is_active ?? 1)),
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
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
  async findMessageByExternalId(externalMessageId: string): Promise<MessageRecord | null> {
    const row = await dbQueryOne('SELECT * FROM messages WHERE external_message_id = ?', [externalMessageId]);
    return row ? mapMessage(row) : null;
  },

  async findConversationByExternalUser(
    channel: ChannelType,
    externalUserId: string,
  ): Promise<ConversationRecord | null> {
    const row = await dbQueryOne(
      `SELECT c.*,
              (SELECT COUNT(*) FROM drafts d WHERE d.conversation_id = c.id AND d.status = 'pending') AS pending_draft_count
       FROM conversations c
       WHERE c.channel = ? AND c.external_user_id = ?`,
      [channel, externalUserId],
    );
    return row ? mapConversation(row) : null;
  },

  async upsertConversation(input: {
    channel: ChannelType;
    externalUserId: string;
    displayName: string;
    simulatedChannel?: PlatformType | null;
    threadUrl?: string | null;
    parentProfile?: ParentProfile | null;
    inboundAt?: string | null;
    preview?: string;
    incrementUnread?: boolean;
    updatedAt?: string;
    skipTouch?: boolean;
  }): Promise<ConversationRecord> {
    const now = new Date().toISOString();
    const existing = await dbQueryOne(
      'SELECT * FROM conversations WHERE channel = ? AND external_user_id = ?',
      [input.channel, input.externalUserId],
    );

    if (existing) {
      const existingName = String(existing.display_name ?? '');
      const candidateName = (input.displayName || input.parentProfile?.parentName || '').trim();
      const nextDisplayName =
        candidateName && !isPlaceholderDisplayName(candidateName)
          ? candidateName
          : existingName;
      const existingProfile = parseParentProfile(existing.profile_json);
      const mergedProfile = mergeParentProfile(existingProfile, input.parentProfile, false);
      const profileJson = mergedProfile ? JSON.stringify(mergedProfile) : null;

      if (input.skipTouch) {
        await dbExecute(
          `UPDATE conversations
           SET display_name = ?,
               simulated_channel = COALESCE(?, simulated_channel),
               thread_url = COALESCE(?, thread_url),
               profile_json = ?
           WHERE id = ?`,
          [
            nextDisplayName,
            input.simulatedChannel ?? null,
            input.threadUrl ?? null,
            profileJson,
            Number(existing.id),
          ],
        );
        return (await this.getConversationById(Number(existing.id)))!;
      }

      const existingUpdatedAt = existing.updated_at ? String(existing.updated_at) : '';
      const candidateUpdatedAt = input.updatedAt ?? now;
      const isNewerTimestamp = !existingUpdatedAt || candidateUpdatedAt >= existingUpdatedAt;
      const nextUpdatedAt = isNewerTimestamp ? candidateUpdatedAt : existingUpdatedAt;
      const nextPreview = isNewerTimestamp
        ? (input.preview ?? (existing.last_message_preview ? String(existing.last_message_preview) : null))
        : (existing.last_message_preview ? String(existing.last_message_preview) : input.preview ?? null);

      const existingInboundAt = existing.last_inbound_at ? String(existing.last_inbound_at) : '';
      const nextInboundAt =
        input.inboundAt && (!existingInboundAt || input.inboundAt >= existingInboundAt)
          ? input.inboundAt
          : existingInboundAt || null;

      const nextUnread = input.incrementUnread
        ? Number(existing.unread_count ?? 0) + 1
        : Number(existing.unread_count ?? 0);
      await dbExecute(
        `UPDATE conversations
         SET display_name = ?,
             simulated_channel = COALESCE(?, simulated_channel),
             thread_url = COALESCE(?, thread_url),
             profile_json = ?,
             last_inbound_at = ?,
             last_message_preview = ?,
             unread_count = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          nextDisplayName,
          input.simulatedChannel ?? null,
          input.threadUrl ?? null,
          profileJson,
          nextInboundAt,
          nextPreview,
          nextUnread,
          nextUpdatedAt,
          Number(existing.id),
        ],
      );
      return (await this.getConversationById(Number(existing.id)))!;
    }

    const initialProfile = mergeParentProfile(null, input.parentProfile, true);
    const initialName =
      (input.displayName && !isPlaceholderDisplayName(input.displayName)
        ? input.displayName
        : input.parentProfile?.parentName || input.displayName) ||
      `${input.channel}:${input.externalUserId}`;
    const initialUpdatedAt = input.updatedAt ?? now;

    const newId = await dbInsert(
      `INSERT INTO conversations (
        channel, external_user_id, display_name, simulated_channel, thread_url, profile_json,
        last_inbound_at, last_message_preview, unread_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.channel,
        input.externalUserId,
        initialName,
        input.simulatedChannel ?? null,
        input.threadUrl ?? null,
        initialProfile ? JSON.stringify(initialProfile) : null,
        input.inboundAt ?? null,
        input.preview ?? null,
        input.incrementUnread ? 1 : 0,
        now,
        initialUpdatedAt,
      ],
    );
    return (await this.getConversationById(newId))!;
  },

  async updateConversationProfile(
    conversationId: number,
    input: { displayName?: string; parentProfile: ParentProfile },
  ): Promise<ConversationRecord | null> {
    const existing = await this.getConversationById(conversationId);
    if (!existing) return null;
    const now = new Date().toISOString();
    const cleanedProfile = mergeParentProfile(null, input.parentProfile, true);
    const nextName = (input.displayName ?? '').trim() || cleanedProfile?.parentName || existing.displayName;
    await dbExecute(
      `UPDATE conversations
       SET display_name = ?,
           profile_json = ?,
           updated_at = ?
       WHERE id = ?`,
      [nextName, cleanedProfile ? JSON.stringify(cleanedProfile) : null, now, conversationId],
    );
    return this.getConversationById(conversationId);
  },

  async getConversationById(id: number): Promise<ConversationRecord | null> {
    const row = await dbQueryOne(
      `SELECT c.*,
              (SELECT COUNT(*) FROM drafts d WHERE d.conversation_id = c.id AND d.status = 'pending') AS pending_draft_count
       FROM conversations c
       WHERE c.id = ?`,
      [id],
    );
    return row ? mapConversation(row) : null;
  },

  async listConversations(filters?: {
    channel?: string;
    status?: string;
    search?: string;
  }): Promise<ConversationRecord[]> {
    const clauses: string[] = [];
    const params: DbParam[] = [];

    if (filters?.channel && filters.channel !== 'all') {
      clauses.push("(c.channel = ? OR (c.channel IN ('simulator', 'extension') AND c.simulated_channel = ?))");
      params.push(filters.channel, filters.channel);
    }

    if (filters?.status === 'pending') {
      clauses.push(`EXISTS (SELECT 1 FROM drafts d WHERE d.conversation_id = c.id AND d.status = 'pending')`);
    } else if (filters?.status === 'sent') {
      clauses.push(
        `EXISTS (SELECT 1 FROM drafts d WHERE d.conversation_id = c.id AND d.status IN ('approved', 'edited_and_sent'))`,
      );
    }

    if (filters?.search && filters.search.trim().length > 0) {
      const q = `%${filters.search.trim()}%`;
      clauses.push(
        "(LOWER(c.display_name) LIKE LOWER(?) OR LOWER(c.external_user_id) LIKE LOWER(?) OR LOWER(COALESCE(c.last_message_preview, '')) LIKE LOWER(?) OR LOWER(COALESCE(c.profile_json, '')) LIKE LOWER(?))",
      );
      params.push(q, q, q, q);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await dbQueryAll(
      `SELECT * FROM (
         SELECT c.*,
                (SELECT COUNT(*) FROM drafts d WHERE d.conversation_id = c.id AND d.status = 'pending') AS pending_draft_count
         FROM conversations c
         ${whereSql}
       ) sub
       ORDER BY sub.updated_at DESC, sub.id DESC`,
      params,
    );
    return rows.map(mapConversation);
  },

  async markConversationRead(conversationId: number): Promise<void> {
    await dbExecute('UPDATE conversations SET unread_count = 0 WHERE id = ?', [conversationId]);
  },

  async insertMessage(input: {
    conversationId: number;
    direction: MessageDirection;
    senderType: SenderType;
    text: string;
    externalMessageId?: string | null;
    metadata?: Record<string, unknown> | null;
    createdAt?: string;
    skipConversationTouch?: boolean;
  }): Promise<MessageRecord> {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const newId = await dbInsert(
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
    if (!input.skipConversationTouch) {
      const convRow = await dbQueryOne('SELECT updated_at FROM conversations WHERE id = ?', [input.conversationId]);
      const existingUpdatedAt = convRow?.updated_at ? String(convRow.updated_at) : '';
      if (!existingUpdatedAt || createdAt >= existingUpdatedAt) {
        await dbExecute('UPDATE conversations SET last_message_preview = ?, updated_at = ? WHERE id = ?', [
          input.text.slice(0, 140),
          createdAt,
          input.conversationId,
        ]);
      }
    }
    const row = await dbQueryOne('SELECT * FROM messages WHERE id = ?', [newId]);
    return mapMessage(row!);
  },

  async getMessageById(id: number): Promise<MessageRecord | null> {
    const row = await dbQueryOne('SELECT * FROM messages WHERE id = ?', [id]);
    return row ? mapMessage(row) : null;
  },

  async listMessages(conversationId: number, limit = 100): Promise<MessageRecord[]> {
    const rows = await dbQueryAll(
      `SELECT * FROM (
        SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT ?
      ) sub ORDER BY created_at ASC, id ASC`,
      [conversationId, limit],
    );
    return rows.map(mapMessage);
  },

  async getLatestInboundMessage(conversationId: number): Promise<MessageRecord | null> {
    const row = await dbQueryOne(
      `SELECT * FROM messages
       WHERE conversation_id = ? AND direction = 'inbound'
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      [conversationId],
    );
    return row ? mapMessage(row) : null;
  },

  async upgradeMessageFromSidebarPreview(
    messageId: number,
    fullText: string,
    externalMessageId: string,
  ): Promise<MessageRecord | null> {
    const existing = await this.getMessageById(messageId);
    if (!existing) return null;
    await dbExecute('UPDATE messages SET text = ?, external_message_id = ? WHERE id = ?', [
      fullText,
      externalMessageId,
      messageId,
    ]);
    const latestRow = await dbQueryOne(
      'SELECT id FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
      [existing.conversationId],
    );
    if (latestRow && Number(latestRow.id) === messageId) {
      await dbExecute('UPDATE conversations SET last_message_preview = ? WHERE id = ?', [
        fullText.slice(0, 140),
        existing.conversationId,
      ]);
    }
    return this.getMessageById(messageId);
  },

  async deleteConversation(conversationId: number): Promise<boolean> {
    const existing = await this.getConversationById(conversationId);
    if (!existing) return false;
    await dbExecute('DELETE FROM bridge_outbox WHERE conversation_id = ?', [conversationId]);
    await dbExecute('DELETE FROM drafts WHERE conversation_id = ?', [conversationId]);
    await dbExecute('DELETE FROM messages WHERE conversation_id = ?', [conversationId]);
    await dbExecute('DELETE FROM conversations WHERE id = ?', [conversationId]);
    return true;
  },

  async markPendingDraftsStatus(
    conversationId: number,
    nextStatus: 'outdated' | 'cancelled_by_native_reply',
    note?: string,
  ): Promise<DraftRecord[]> {
    const pendingRows = await dbQueryAll(
      `SELECT id FROM drafts WHERE conversation_id = ? AND status = 'pending'`,
      [conversationId],
    );
    if (pendingRows.length === 0) return [];
    const now = new Date().toISOString();
    await dbExecute(
      `UPDATE drafts
       SET status = ?, reviewer_note = COALESCE(?, reviewer_note), updated_at = ?
       WHERE conversation_id = ? AND status = 'pending'`,
      [nextStatus, note ?? null, now, conversationId],
    );
    const updated: DraftRecord[] = [];
    for (const r of pendingRows) {
      const d = await this.getDraftById(Number(r.id));
      if (d) updated.push(d);
    }
    return updated;
  },

  async createDraft(input: {
    conversationId: number;
    triggerMessageId: number | null;
    draftText: string;
    citations: Citation[];
    suggestedMediaIds?: number[];
    confidence: ConfidenceLevel;
    needsHumanAttention: boolean;
    attentionReason: string | null;
    detectedLanguage: 'vi' | 'en';
    aiEngine: 'gemini' | 'local-fallback';
    status?: DraftStatus;
  }): Promise<DraftRecord> {
    const now = new Date().toISOString();
    const newId = await dbInsert(
      `INSERT INTO drafts (
        conversation_id, trigger_message_id, draft_text, citations_json, suggested_media_ids_json,
        confidence, needs_human_attention, attention_reason, detected_language,
        ai_engine, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.conversationId,
        input.triggerMessageId,
        input.draftText,
        JSON.stringify(input.citations),
        JSON.stringify(input.suggestedMediaIds ?? []),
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
    return (await this.getDraftById(newId))!;
  },

  async getDraftById(id: number): Promise<DraftRecord | null> {
    const row = await dbQueryOne('SELECT * FROM drafts WHERE id = ?', [id]);
    return row ? mapDraft(row) : null;
  },

  async listDrafts(conversationId: number, limit = 25): Promise<DraftRecord[]> {
    const rows = await dbQueryAll(
      'SELECT * FROM drafts WHERE conversation_id = ? ORDER BY id DESC LIMIT ?',
      [conversationId, limit],
    );
    return rows.map(mapDraft);
  },

  async updateDraftOutcome(
    draftId: number,
    input: {
      status: DraftStatus;
      finalText?: string | null;
      reviewerName?: string | null;
      reviewerNote?: string | null;
      sentAt?: string | null;
    },
  ): Promise<DraftRecord | null> {
    const now = new Date().toISOString();
    await dbExecute(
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

  async getStats(): Promise<{
    pendingDrafts: number;
    sentToday: number;
    totalConversations: number;
    faqCount: number;
    mediaCount: number;
    knowledgeDocCount: number;
  }> {
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const [pendingRow, sentRow, convRow, faqRow, mediaRow, docRow] = await Promise.all([
      dbQueryOne(`SELECT COUNT(*) AS cnt FROM drafts WHERE status = 'pending'`),
      dbQueryOne(
        `SELECT COUNT(*) AS cnt FROM drafts WHERE status IN ('approved', 'edited_and_sent') AND sent_at LIKE ?`,
        [`${todayPrefix}%`],
      ),
      dbQueryOne('SELECT COUNT(*) AS cnt FROM conversations'),
      dbQueryOne('SELECT COUNT(*) AS cnt FROM approved_faqs'),
      dbQueryOne('SELECT COUNT(*) AS cnt FROM media_assets'),
      dbQueryOne('SELECT COUNT(*) AS cnt FROM knowledge_documents WHERE is_active = 1'),
    ]);
    return {
      pendingDrafts: Number(pendingRow?.cnt ?? 0),
      sentToday: Number(sentRow?.cnt ?? 0),
      totalConversations: Number(convRow?.cnt ?? 0),
      faqCount: Number(faqRow?.cnt ?? 0),
      mediaCount: Number(mediaRow?.cnt ?? 0),
      knowledgeDocCount: Number(docRow?.cnt ?? 0),
    };
  },

  async listFaqs(): Promise<ApprovedFaqRecord[]> {
    const rows = await dbQueryAll('SELECT * FROM approved_faqs ORDER BY id DESC');
    return rows.map(mapFaq);
  },

  async createFaq(input: {
    question: string;
    answer: string;
    sourceDraftId?: number | null;
    createdBy?: string | null;
  }): Promise<ApprovedFaqRecord> {
    const now = new Date().toISOString();
    const newId = await dbInsert(
      `INSERT INTO approved_faqs (question, answer, source_draft_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [input.question.trim(), input.answer.trim(), input.sourceDraftId ?? null, input.createdBy ?? null, now],
    );
    const row = await dbQueryOne('SELECT * FROM approved_faqs WHERE id = ?', [newId]);
    return mapFaq(row!);
  },

  async deleteFaq(id: number): Promise<boolean> {
    const res = await dbExecute('DELETE FROM approved_faqs WHERE id = ?', [id]);
    return res.changes > 0;
  },

  async enqueueBridgeOutbox(input: {
    conversationId: number;
    draftId?: number | null;
    platform: PlatformType;
    externalUserId: string;
    displayName: string;
    threadUrl?: string | null;
    text: string;
    mediaIds?: number[];
  }): Promise<BridgeOutboxItem> {
    const now = new Date().toISOString();
    const newId = await dbInsert(
      `INSERT INTO bridge_outbox (
        conversation_id, draft_id, platform, external_user_id, display_name,
        thread_url, text, media_ids_json, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
      [
        input.conversationId,
        input.draftId ?? null,
        input.platform,
        input.externalUserId,
        input.displayName,
        input.threadUrl ?? null,
        input.text,
        JSON.stringify(input.mediaIds ?? []),
        now,
        now,
      ],
    );
    return (await this.getBridgeOutboxById(newId))!;
  },

  async getBridgeOutboxById(id: number): Promise<BridgeOutboxItem | null> {
    const row = await dbQueryOne('SELECT * FROM bridge_outbox WHERE id = ?', [id]);
    return row ? mapOutboxItem(row) : null;
  },

  async listBridgeOutbox(status?: BridgeOutboxStatus, platform?: string): Promise<BridgeOutboxItem[]> {
    const clauses: string[] = [];
    const params: DbParam[] = [];
    if (status) {
      clauses.push('status = ?');
      params.push(status);
    }
    if (platform) {
      clauses.push('platform = ?');
      params.push(platform);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await dbQueryAll(`SELECT * FROM bridge_outbox ${whereSql} ORDER BY id ASC`, params);
    return rows.map(mapOutboxItem);
  },

  async updateBridgeOutboxStatus(
    id: number,
    status: BridgeOutboxStatus,
    errorMessage?: string | null,
  ): Promise<BridgeOutboxItem | null> {
    const now = new Date().toISOString();
    const deliveredAt = status === 'sent' || status === 'filled' ? now : null;
    await dbExecute(
      `UPDATE bridge_outbox
       SET status = ?,
           error_message = ?,
           delivered_at = COALESCE(?, delivered_at),
           updated_at = ?
       WHERE id = ?`,
      [status, errorMessage ?? null, deliveredAt, now, id],
    );

    const item = await this.getBridgeOutboxById(id);
    if (item) {
      const msgRows = await dbQueryAll(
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
            await dbExecute('UPDATE messages SET metadata_json = ? WHERE id = ?', [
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

  async countUsers(): Promise<number> {
    const row = await dbQueryOne('SELECT COUNT(*) AS cnt FROM users');
    return Number(row?.cnt ?? 0);
  },

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    const row = await dbQueryOne('SELECT * FROM users WHERE LOWER(username) = LOWER(?)', [username.trim()]);
    return row ? mapUser(row) : null;
  },

  async findUserById(id: number): Promise<UserRecord | null> {
    const row = await dbQueryOne('SELECT * FROM users WHERE id = ?', [id]);
    return row ? mapUser(row) : null;
  },

  async listUsers(): Promise<PublicUser[]> {
    const rows = await dbQueryAll('SELECT * FROM users ORDER BY id ASC');
    return rows.map((r) => toPublicUser(mapUser(r)));
  },

  async createUser(input: {
    username: string;
    displayName: string;
    role: UserRole;
    passwordHash: string;
  }): Promise<PublicUser> {
    const now = new Date().toISOString();
    const newId = await dbInsert(
      `INSERT INTO users (username, display_name, role, password_hash, active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`,
      [input.username.trim().toLowerCase(), input.displayName.trim(), input.role, input.passwordHash, now],
    );
    return toPublicUser((await this.findUserById(newId))!);
  },

  async updateUserPassword(id: number, passwordHash: string): Promise<boolean> {
    const res = await dbExecute('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, id]);
    return res.changes > 0;
  },

  async deleteUser(id: number): Promise<boolean> {
    const res = await dbExecute('DELETE FROM users WHERE id = ?', [id]);
    return res.changes > 0;
  },

  async listMediaAssets(filters?: { category?: string; search?: string }): Promise<MediaAssetRecord[]> {
    const clauses: string[] = [];
    const params: DbParam[] = [];
    if (filters?.category && filters.category !== 'all') {
      clauses.push('category = ?');
      params.push(filters.category.trim());
    }
    if (filters?.search && filters.search.trim().length > 0) {
      const q = `%${filters.search.trim()}%`;
      clauses.push(
        '(LOWER(name) LIKE LOWER(?) OR LOWER(category) LIKE LOWER(?) OR LOWER(tags) LIKE LOWER(?) OR LOWER(description) LIKE LOWER(?))',
      );
      params.push(q, q, q, q);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await dbQueryAll(
      `SELECT id, name, category, tags, description, mime_type, size_bytes, created_by, created_at
       FROM media_assets
       ${whereSql}
       ORDER BY id DESC`,
      params,
    );
    return rows.map(mapMediaAsset);
  },

  async getMediaAssetsByIds(ids: number[]): Promise<MediaAssetRecord[]> {
    const cleanIds = Array.from(new Set(ids.filter((n) => Number.isFinite(n) && n > 0)));
    if (cleanIds.length === 0) return [];
    const placeholders = cleanIds.map(() => '?').join(', ');
    const rows = await dbQueryAll(
      `SELECT id, name, category, tags, description, mime_type, size_bytes, created_by, created_at
       FROM media_assets
       WHERE id IN (${placeholders})`,
      cleanIds,
    );
    const byId = new Map<number, MediaAssetRecord>();
    for (const r of rows) {
      const item = mapMediaAsset(r);
      byId.set(item.id, item);
    }
    return cleanIds.map((id) => byId.get(id)).filter((x): x is MediaAssetRecord => Boolean(x));
  },

  async getMediaAssetWithData(id: number): Promise<MediaAssetWithData | null> {
    const row = await dbQueryOne('SELECT * FROM media_assets WHERE id = ?', [id]);
    if (!row) return null;
    return {
      ...mapMediaAsset(row),
      dataBase64: String(row.data_base64 ?? ''),
    };
  },

  async createMediaAsset(input: {
    name: string;
    category?: string;
    tags?: string;
    description?: string;
    mimeType: string;
    dataBase64: string;
    sizeBytes: number;
    createdBy?: string | null;
  }): Promise<MediaAssetRecord> {
    const now = new Date().toISOString();
    const newId = await dbInsert(
      `INSERT INTO media_assets (
        name, category, tags, description, mime_type, data_base64, size_bytes, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.name.trim(),
        (input.category ?? 'Khác').trim() || 'Khác',
        (input.tags ?? '').trim(),
        (input.description ?? '').trim(),
        input.mimeType,
        input.dataBase64,
        input.sizeBytes,
        input.createdBy ?? null,
        now,
      ],
    );
    const row = await dbQueryOne(
      'SELECT id, name, category, tags, description, mime_type, size_bytes, created_by, created_at FROM media_assets WHERE id = ?',
      [newId],
    );
    return mapMediaAsset(row!);
  },

  async deleteMediaAsset(id: number): Promise<boolean> {
    const res = await dbExecute('DELETE FROM media_assets WHERE id = ?', [id]);
    return res.changes > 0;
  },

  async attachImagesToMessage(messageId: number, images: IncomingImagePayload[]): Promise<MessageRecord | null> {
    if (!Array.isArray(images) || images.length === 0) return null;
    const existing = await this.getMessageById(messageId);
    if (!existing) return null;
    const existingImgs = Array.isArray(existing.metadata?.images) ? existing.metadata.images : [];
    if (existingImgs.length > 0) return existing;
    const nextMetadata: Record<string, unknown> = {
      ...(existing.metadata ?? {}),
      images: images.slice(0, 3),
    };
    await dbExecute('UPDATE messages SET metadata_json = ? WHERE id = ?', [
      JSON.stringify(nextMetadata),
      messageId,
    ]);
    return this.getMessageById(messageId);
  },

  async listKnowledgeDocuments(filters?: {
    activeOnly?: boolean;
    category?: string;
    search?: string;
  }): Promise<KnowledgeDocumentRecord[]> {
    const clauses: string[] = [];
    const params: DbParam[] = [];
    if (filters?.activeOnly) {
      clauses.push('is_active = 1');
    }
    if (filters?.category && filters.category !== 'all') {
      clauses.push('category = ?');
      params.push(filters.category.trim());
    }
    if (filters?.search && filters.search.trim().length > 0) {
      const q = `%${filters.search.trim()}%`;
      clauses.push(
        '(LOWER(title) LIKE LOWER(?) OR LOWER(category) LIKE LOWER(?) OR LOWER(content) LIKE LOWER(?) OR LOWER(COALESCE(source_filename, \'\')) LIKE LOWER(?))',
      );
      params.push(q, q, q, q);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await dbQueryAll(
      `SELECT * FROM knowledge_documents ${whereSql} ORDER BY priority DESC, updated_at DESC, id DESC`,
      params,
    );
    return rows.map(mapKnowledgeDocument);
  },

  async getKnowledgeDocumentById(id: number): Promise<KnowledgeDocumentRecord | null> {
    const row = await dbQueryOne('SELECT * FROM knowledge_documents WHERE id = ?', [id]);
    return row ? mapKnowledgeDocument(row) : null;
  },

  async createKnowledgeDocument(input: {
    title: string;
    category?: string;
    sourceFilename?: string | null;
    content: string;
    priority?: number;
    isActive?: boolean;
    createdBy?: string | null;
  }): Promise<KnowledgeDocumentRecord> {
    const now = new Date().toISOString();
    const priority =
      typeof input.priority === 'number' && Number.isFinite(input.priority) ? Math.round(input.priority) : 100;
    const isActive = input.isActive === false ? 0 : 1;
    const newId = await dbInsert(
      `INSERT INTO knowledge_documents (
        title, category, source_filename, content, priority, is_active, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.title.trim(),
        (input.category ?? 'Cập nhật mới nhất').trim() || 'Cập nhật mới nhất',
        input.sourceFilename ? input.sourceFilename.trim() : null,
        input.content.trim(),
        priority,
        isActive,
        input.createdBy ?? null,
        now,
        now,
      ],
    );
    return (await this.getKnowledgeDocumentById(newId))!;
  },

  async updateKnowledgeDocument(
    id: number,
    input: {
      title?: string;
      category?: string;
      content?: string;
      priority?: number;
      isActive?: boolean;
    },
  ): Promise<KnowledgeDocumentRecord | null> {
    const existing = await this.getKnowledgeDocumentById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const nextTitle = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : existing.title;
    const nextCategory =
      typeof input.category === 'string' && input.category.trim() ? input.category.trim() : existing.category;
    const nextContent =
      typeof input.content === 'string' && input.content.trim() ? input.content.trim() : existing.content;
    const nextPriority =
      typeof input.priority === 'number' && Number.isFinite(input.priority)
        ? Math.round(input.priority)
        : existing.priority;
    const nextActive = typeof input.isActive === 'boolean' ? (input.isActive ? 1 : 0) : existing.isActive ? 1 : 0;

    await dbExecute(
      `UPDATE knowledge_documents
       SET title = ?,
           category = ?,
           content = ?,
           priority = ?,
           is_active = ?,
           updated_at = ?
       WHERE id = ?`,
      [nextTitle, nextCategory, nextContent, nextPriority, nextActive, now, id],
    );
    return this.getKnowledgeDocumentById(id);
  },

  async deleteKnowledgeDocument(id: number): Promise<boolean> {
    const res = await dbExecute('DELETE FROM knowledge_documents WHERE id = ?', [id]);
    return res.changes > 0;
  },

  async getKv<T>(key: string): Promise<T | null> {
    const row = await dbQueryOne('SELECT value_json, expires_at FROM app_kv WHERE key = ?', [key]);
    if (!row) return null;
    if (typeof row.expires_at === 'string' && row.expires_at.length > 0) {
      if (Date.parse(row.expires_at) <= Date.now()) {
        return null;
      }
    }
    try {
      return JSON.parse(String(row.value_json)) as T;
    } catch {
      return null;
    }
  },

  async setKv(key: string, value: unknown, ttlMs?: number | null): Promise<void> {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresIso = typeof ttlMs === 'number' && ttlMs > 0 ? new Date(nowMs + ttlMs).toISOString() : null;
    await dbExecute(
      `INSERT INTO app_kv (key, value_json, expires_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         expires_at = excluded.expires_at,
         updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), expiresIso, nowIso],
    );
  },

  async deleteKv(key: string): Promise<void> {
    await dbExecute('DELETE FROM app_kv WHERE key = ?', [key]);
  },

  async listKvByPrefix<T>(prefix: string): Promise<Array<{ key: string; value: T }>> {
    const rows = await dbQueryAll('SELECT key, value_json, expires_at FROM app_kv WHERE key LIKE ?', [
      `${prefix}%`,
    ]);
    const nowMs = Date.now();
    const result: Array<{ key: string; value: T }> = [];
    for (const row of rows) {
      if (typeof row.expires_at === 'string' && row.expires_at.length > 0 && Date.parse(row.expires_at) <= nowMs) {
        continue;
      }
      try {
        result.push({ key: String(row.key), value: JSON.parse(String(row.value_json)) as T });
      } catch {
        // skip corrupted row
      }
    }
    return result;
  },
};
