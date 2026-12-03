import { Router, type NextFunction, type Request, type Response } from 'express';
import { config } from '../config.js';
import { getChannelsStatus } from '../channels/registry.js';
import { getExtensionBridgeStatus, recordExtensionHeartbeat } from '../channels/extension.js';
import { getDatabaseInfo } from '../db/database.js';
import { repository } from '../db/repository.js';
import { sanitizeParentProfile } from '../services/profile-extractor.js';
import { extractTextFromUploadedFile } from '../services/doc-parser.js';
import { getKnowledgeSummary } from '../ai/knowledge.js';
import { registerSseClient, broadcastEvent } from '../services/realtime.js';
import {
  claimConversation,
  getConversationClaim,
  listActiveClaims,
  releaseConversation,
} from '../services/presence.js';
import {
  hashPassword,
  requireAdmin,
  requireAuth,
  requireAuthOrBridgeKey,
  type AuthenticatedRequest,
} from '../auth/auth.js';
import {
  ackBridgeOutbox,
  approveAndSendDraft,
  generateDraftForConversation,
  handleIncomingMessage,
  HttpError,
  rejectDraft,
  sendManualReply,
} from '../services/hitl.js';
import type {
  BridgeOutboxStatus,
  ChannelType,
  IncomingImagePayload,
  MessageRecord,
  PlatformType,
  UserRole,
} from '../types.js';

export const apiRouter = Router();

const ALLOWED_IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_IMAGE_BYTES = 2_500_000;

function parseImageDataUrl(raw: unknown): { mimeType: string; dataBase64: string; sizeBytes: number } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return null;
  let mimeType = match[1].toLowerCase();
  if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
  if (!ALLOWED_IMAGE_MIME.has(mimeType)) return null;
  const dataBase64 = match[2];
  const sizeBytes = Buffer.from(dataBase64, 'base64').byteLength;
  if (sizeBytes <= 0 || sizeBytes > MAX_IMAGE_BYTES) return null;
  return { mimeType, dataBase64, sizeBytes };
}

function collectInboundImages(rawImages: unknown, singleImageDataUrl?: unknown): IncomingImagePayload[] {
  const out: IncomingImagePayload[] = [];
  const list = Array.isArray(rawImages) ? rawImages : [];
  for (const item of list) {
    if (out.length >= 3) break;
    if (typeof item === 'string') {
      const parsed = parseImageDataUrl(item);
      if (parsed) out.push({ mimeType: parsed.mimeType, dataBase64: parsed.dataBase64 });
    } else if (item && typeof item === 'object') {
      const obj = item as { dataUrl?: unknown; mimeType?: unknown; dataBase64?: unknown };
      if (typeof obj.dataUrl === 'string') {
        const parsed = parseImageDataUrl(obj.dataUrl);
        if (parsed) out.push({ mimeType: parsed.mimeType, dataBase64: parsed.dataBase64 });
      } else if (typeof obj.mimeType === 'string' && typeof obj.dataBase64 === 'string') {
        const parsed = parseImageDataUrl(`data:${obj.mimeType};base64,${obj.dataBase64}`);
        if (parsed) out.push({ mimeType: parsed.mimeType, dataBase64: parsed.dataBase64 });
      }
    }
  }
  if (out.length < 3 && typeof singleImageDataUrl === 'string') {
    const parsed = parseImageDataUrl(singleImageDataUrl);
    if (parsed) out.push({ mimeType: parsed.mimeType, dataBase64: parsed.dataBase64 });
  }
  return out;
}

function sanitizeMessagesForClient(messages: MessageRecord[]): MessageRecord[] {
  return messages.map((m) => {
    const rawImgs = m.metadata?.images;
    if (!Array.isArray(rawImgs) || rawImgs.length === 0) return m;
    const stripped = rawImgs.map((img, index) => {
      const obj = (img && typeof img === 'object' ? img : {}) as { mimeType?: string };
      return {
        index,
        mimeType: obj.mimeType || 'image/jpeg',
        url: `/api/messages/${m.id}/image/${index}`,
      };
    });
    return {
      ...m,
      metadata: {
        ...m.metadata,
        images: stripped,
      },
    };
  });
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function parseIdParam(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const id = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(id) || id <= 0) {
    throw new HttpError(400, 'ID không hợp lệ.');
  }
  return id;
}

apiRouter.get(
  '/status',
  requireAuthOrBridgeKey,
  asyncHandler(async (_req: Request, res: Response) => {
    const [stats, channels] = await Promise.all([repository.getStats(), getChannelsStatus()]);
    const knowledge = getKnowledgeSummary();
    res.json({
      ok: true,
      storage: getDatabaseInfo(),
      realtimeMode: config.isServerless ? 'polling' : 'sse',
      ai: {
        geminiConfigured: Boolean(config.gemini.apiKey),
        model: config.gemini.model,
        useContextCache: config.gemini.useContextCache,
        mode: config.gemini.apiKey ? 'gemini' : 'local-fallback',
      },
      channels,
      stats,
      knowledge: {
        sectionCount: knowledge.sectionCount,
        charCount: knowledge.charCount,
        sourceCount: knowledge.sourceFiles.length,
      },
    });
  }),
);

apiRouter.get('/events', requireAuth, (req: Request, res: Response) => {
  registerSseClient(res);
  req.on('close', () => {
    res.end();
  });
});

apiRouter.get(
  '/conversations',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const channel = typeof req.query.channel === 'string' ? req.query.channel : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const [rawConversations, stats, claimsMap] = await Promise.all([
      repository.listConversations({ channel, status, search }),
      repository.getStats(),
      listActiveClaims(),
    ]);
    const conversations = rawConversations.map((c) => ({
      ...c,
      claimedBy: claimsMap.get(c.id) ?? null,
    }));
    res.json({ conversations, stats });
  }),
);

apiRouter.get(
  '/conversations/:id',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id);
    const conversation = await repository.getConversationById(id);
    if (!conversation) {
      throw new HttpError(404, `Không tìm thấy hội thoại #${id}`);
    }
    await repository.markConversationRead(id);
    const [messages, drafts, refreshed, claimedBy] = await Promise.all([
      repository.listMessages(id, 100),
      repository.listDrafts(id, 25),
      repository.getConversationById(id),
      getConversationClaim(id),
    ]);
    res.json({
      conversation: {
        ...(refreshed ?? conversation),
        claimedBy,
      },
      messages: sanitizeMessagesForClient(messages),
      drafts,
    });
  }),
);

apiRouter.get(
  '/messages/:id/image/:idx',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id);
    const idxRaw = Array.isArray(req.params.idx) ? req.params.idx[0] : req.params.idx;
    const idx = Number.parseInt(idxRaw ?? '', 10);
    if (!Number.isFinite(idx) || idx < 0) {
      throw new HttpError(400, 'Chỉ số ảnh không hợp lệ.');
    }
    const msg = await repository.getMessageById(id);
    const rawImgs = msg?.metadata?.images;
    if (!msg || !Array.isArray(rawImgs) || !rawImgs[idx]) {
      throw new HttpError(404, 'Không tìm thấy hình ảnh đính kèm.');
    }
    const imgObj = rawImgs[idx] as { mimeType?: unknown; dataBase64?: unknown };
    if (typeof imgObj.mimeType !== 'string' || typeof imgObj.dataBase64 !== 'string') {
      throw new HttpError(404, 'Dữ liệu hình ảnh không hợp lệ.');
    }
    const buf = Buffer.from(imgObj.dataBase64, 'base64');
    res.setHeader('Content-Type', imgObj.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(buf);
  }),
);

apiRouter.post(
  '/conversations/:id/claim',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const id = parseIdParam(req.params.id);
    const conv = await repository.getConversationById(id);
    if (!conv) {
      throw new HttpError(404, `Không tìm thấy hội thoại #${id}`);
    }
    const user = req.currentUser!;
    const claim = await claimConversation(id, user);
    res.json({ ok: true, claimedBy: claim });
  }),
);

apiRouter.post(
  '/conversations/:id/release',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const id = parseIdParam(req.params.id);
    await releaseConversation(id, req.currentUser?.id);
    res.json({ ok: true });
  }),
);

apiRouter.post(
  '/conversations/:id/profile',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id);
    const body = (req.body ?? {}) as {
      displayName?: string;
      parentProfile?: unknown;
    };
    const sanitized = sanitizeParentProfile(body.parentProfile) ?? {};
    const updated = await repository.updateConversationProfile(id, {
      displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
      parentProfile: sanitized,
    });
    if (!updated) {
      throw new HttpError(404, `Không tìm thấy hội thoại #${id}`);
    }
    broadcastEvent('conversation_updated', { conversation: updated });
    res.json({ ok: true, conversation: updated });
  }),
);

apiRouter.delete(
  '/conversations/:id',
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id);
    const deleted = await repository.deleteConversation(id);
    if (!deleted) {
      throw new HttpError(404, `Không tìm thấy hội thoại #${id}`);
    }
    broadcastEvent('conversation_deleted', { conversationId: id });
    res.json({ ok: true, deletedId: id });
  }),
);

apiRouter.post(
  '/drafts/:id/approve',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const id = parseIdParam(req.params.id);
    const body = (req.body ?? {}) as {
      editedText?: string;
      reviewerName?: string;
      saveAsFaq?: boolean;
      faqQuestion?: string;
      mediaIds?: unknown[];
    };
    const mediaIds = Array.isArray(body.mediaIds)
      ? body.mediaIds.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0)
      : [];
    const result = await approveAndSendDraft(id, {
      ...body,
      mediaIds,
      reviewerName: req.currentUser?.displayName || body.reviewerName,
    });
    res.json({ ok: true, ...result });
  }),
);

apiRouter.post(
  '/drafts/:id/regenerate',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id);
    const existing = await repository.getDraftById(id);
    if (!existing) {
      throw new HttpError(404, `Không tìm thấy bản nháp #${id}`);
    }
    const body = (req.body ?? {}) as { instruction?: string };
    const draft = await generateDraftForConversation(existing.conversationId, body.instruction);
    res.json({ ok: true, draft });
  }),
);

apiRouter.post(
  '/drafts/:id/reject',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const id = parseIdParam(req.params.id);
    const body = (req.body ?? {}) as { reviewerName?: string; note?: string };
    const draft = await rejectDraft(id, req.currentUser?.displayName || body.reviewerName, body.note);
    res.json({ ok: true, draft });
  }),
);

apiRouter.post(
  '/conversations/:id/manual-reply',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const id = parseIdParam(req.params.id);
    const body = (req.body ?? {}) as { text?: string; reviewerName?: string; mediaIds?: unknown[] };
    const mediaIds = Array.isArray(body.mediaIds)
      ? body.mediaIds.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0)
      : [];
    const result = await sendManualReply(
      id,
      body.text ?? '',
      req.currentUser?.displayName || body.reviewerName,
      mediaIds,
    );
    res.json({ ok: true, ...result });
  }),
);

apiRouter.get(
  '/faqs',
  requireAuthOrBridgeKey,
  asyncHandler(async (_req: Request, res: Response) => {
    res.json({ faqs: await repository.listFaqs() });
  }),
);

apiRouter.post(
  '/faqs',
  requireAuthOrBridgeKey,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body ?? {}) as { question?: string; answer?: string; createdBy?: string };
    if (!body.question?.trim() || !body.answer?.trim()) {
      throw new HttpError(400, 'Cần nhập đầy đủ cả câu hỏi và câu trả lời chuẩn.');
    }
    const faq = await repository.createFaq({
      question: body.question,
      answer: body.answer,
      createdBy: req.currentUser?.displayName || body.createdBy?.trim() || 'Pythaverse Staff',
    });
    broadcastEvent('faq_updated', { faq });
    res.status(201).json({ ok: true, faq });
  }),
);

apiRouter.delete(
  '/faqs/:id',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id);
    const deleted = await repository.deleteFaq(id);
    if (!deleted) {
      throw new HttpError(404, `Không tìm thấy FAQ #${id}`);
    }
    broadcastEvent('faq_updated', { deletedId: id });
    res.json({ ok: true });
  }),
);

apiRouter.get(
  '/knowledge',
  requireAuth,
  asyncHandler(async (_req: Request, res: Response) => {
    const dynamicDocs = await repository.listKnowledgeDocuments();
    res.json({ ...getKnowledgeSummary(), dynamicDocs });
  }),
);

apiRouter.get(
  '/knowledge/docs',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const docs = await repository.listKnowledgeDocuments({ category, search });
    res.json({ ok: true, docs });
  }),
);

apiRouter.post(
  '/knowledge/extract',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { fileName?: string; fileDataUrl?: string };
    if (!body.fileDataUrl || typeof body.fileDataUrl !== 'string') {
      throw new HttpError(400, 'Vui lòng chọn file tài liệu để trích xuất.');
    }
    try {
      const result = await extractTextFromUploadedFile({
        fileName: body.fileName || 'tai-lieu',
        fileDataUrl: body.fileDataUrl,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : 'Không đọc được nội dung file.');
    }
  }),
);

apiRouter.post(
  '/knowledge/docs',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body ?? {}) as {
      title?: string;
      category?: string;
      content?: string;
      fileName?: string;
      fileDataUrl?: string;
      priority?: number;
    };
    let content = (body.content ?? '').trim();
    const sourceFilename = body.fileName?.trim() || null;

    if (!content && body.fileDataUrl && typeof body.fileDataUrl === 'string') {
      try {
        const extracted = await extractTextFromUploadedFile({
          fileName: sourceFilename || 'tai-lieu',
          fileDataUrl: body.fileDataUrl,
        });
        content = extracted.text;
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : 'Không đọc được nội dung file tải lên.');
      }
    }

    const title =
      (body.title ?? '').trim() ||
      (sourceFilename ? sourceFilename.replace(/\.[^.]+$/, '') : '');
    if (!title) {
      throw new HttpError(400, 'Vui lòng nhập tiêu đề tài liệu.');
    }
    if (!content) {
      throw new HttpError(400, 'Vui lòng nhập hoặc trích xuất nội dung tài liệu cho AI học.');
    }

    const doc = await repository.createKnowledgeDocument({
      title,
      category: body.category,
      sourceFilename,
      content,
      priority: typeof body.priority === 'number' ? body.priority : 100,
      isActive: true,
      createdBy: req.currentUser?.displayName || 'Admin Pythaverse',
    });
    broadcastEvent('knowledge_updated', { doc });
    res.status(201).json({ ok: true, doc });
  }),
);

apiRouter.post(
  '/knowledge/docs/:id',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id);
    const body = (req.body ?? {}) as {
      title?: string;
      category?: string;
      content?: string;
      priority?: number;
      isActive?: boolean;
    };
    const doc = await repository.updateKnowledgeDocument(id, body);
    if (!doc) {
      throw new HttpError(404, `Không tìm thấy tài liệu #${id}`);
    }
    broadcastEvent('knowledge_updated', { doc });
    res.json({ ok: true, doc });
  }),
);

apiRouter.delete(
  '/knowledge/docs/:id',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id);
    const deleted = await repository.deleteKnowledgeDocument(id);
    if (!deleted) {
      throw new HttpError(404, `Không tìm thấy tài liệu #${id}`);
    }
    broadcastEvent('knowledge_updated', { deletedId: id });
    res.json({ ok: true });
  }),
);

apiRouter.get(
  '/media',
  requireAuthOrBridgeKey,
  asyncHandler(async (req: Request, res: Response) => {
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const media = await repository.listMediaAssets({ category, search });
    res.json({ ok: true, media });
  }),
);

apiRouter.post(
  '/media',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = (req.body ?? {}) as {
      name?: string;
      category?: string;
      tags?: string;
      description?: string;
      dataUrl?: string;
    };
    const name = (body.name ?? '').trim();
    if (!name) {
      throw new HttpError(400, 'Vui lòng đặt tên cho hình ảnh.');
    }
    const parsed = parseImageDataUrl(body.dataUrl);
    if (!parsed) {
      throw new HttpError(400, 'File ảnh không hợp lệ hoặc vượt quá 2.5MB (hỗ trợ JPG, PNG, WEBP, GIF).');
    }
    const asset = await repository.createMediaAsset({
      name,
      category: body.category,
      tags: body.tags,
      description: body.description,
      mimeType: parsed.mimeType,
      dataBase64: parsed.dataBase64,
      sizeBytes: parsed.sizeBytes,
      createdBy: req.currentUser?.displayName || 'Admin Pythaverse',
    });
    broadcastEvent('media_updated', { asset });
    res.status(201).json({ ok: true, asset });
  }),
);

apiRouter.delete(
  '/media/:id',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id);
    const deleted = await repository.deleteMediaAsset(id);
    if (!deleted) {
      throw new HttpError(404, `Không tìm thấy ảnh #${id}`);
    }
    broadcastEvent('media_updated', { deletedId: id });
    res.json({ ok: true });
  }),
);

apiRouter.get(
  '/media/:id/raw',
  requireAuthOrBridgeKey,
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id);
    const asset = await repository.getMediaAssetWithData(id);
    if (!asset) {
      throw new HttpError(404, `Không tìm thấy ảnh #${id}`);
    }
    const buf = Buffer.from(asset.dataBase64, 'base64');
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(buf);
  }),
);

apiRouter.get(
  '/users',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req: Request, res: Response) => {
    res.json({ users: await repository.listUsers() });
  }),
);

apiRouter.post(
  '/users',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      username?: string;
      displayName?: string;
      password?: string;
      role?: string;
    };
    const username = (body.username ?? '').trim().toLowerCase();
    const displayName = (body.displayName ?? '').trim();
    const password = body.password ?? '';
    const role: UserRole = body.role === 'admin' ? 'admin' : 'reviewer';

    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      throw new HttpError(400, 'Tên đăng nhập dài 3–32 ký tự, chỉ gồm chữ thường, số, ., _, -.');
    }
    if (!displayName) {
      throw new HttpError(400, 'Vui lòng nhập tên hiển thị của nhân sự.');
    }
    if (password.length < 6) {
      throw new HttpError(400, 'Mật khẩu phải có ít nhất 6 ký tự.');
    }
    if (await repository.findUserByUsername(username)) {
      throw new HttpError(409, `Tên đăng nhập "${username}" đã tồn tại.`);
    }

    const user = await repository.createUser({
      username,
      displayName,
      role,
      passwordHash: hashPassword(password),
    });
    res.status(201).json({ ok: true, user });
  }),
);

apiRouter.delete(
  '/users/:id',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const id = parseIdParam(req.params.id);
    if (req.currentUser?.id === id) {
      throw new HttpError(400, 'Không thể tự xóa tài khoản đang đăng nhập.');
    }
    const deleted = await repository.deleteUser(id);
    if (!deleted) {
      throw new HttpError(404, `Không tìm thấy nhân sự #${id}`);
    }
    res.json({ ok: true });
  }),
);

apiRouter.post(
  '/simulator/send',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      simulatedChannel?: Exclude<ChannelType, 'simulator'>;
      userId?: string;
      displayName?: string;
      text?: string;
      imageDataUrl?: string;
      images?: unknown[];
      immediate?: boolean;
    };

    const images = collectInboundImages(body.images, body.imageDataUrl);
    const text = (body.text ?? '').trim() || (images.length > 0 ? '[Phụ huynh gửi hình ảnh]' : '');
    if (!text) {
      throw new HttpError(400, 'Vui lòng nhập nội dung tin nhắn hoặc chọn hình ảnh giả lập.');
    }

    const simulatedChannel: Exclude<ChannelType, 'simulator'> =
      body.simulatedChannel === 'whatsapp' || body.simulatedChannel === 'telegram'
        ? body.simulatedChannel
        : 'messenger';

    const userId = (body.userId ?? `sim_${simulatedChannel}_parent_1`).trim();
    const displayName = (body.displayName ?? `Phụ huynh Test (${simulatedChannel})`).trim();

    const result = await handleIncomingMessage(
      {
        channel: 'simulator',
        simulatedChannel,
        externalUserId: userId,
        displayName,
        text,
        images,
        externalMessageId: `sim_in_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        timestampMs: Date.now(),
      },
      { immediate: body.immediate ?? true },
    );

    res.status(201).json({ ok: true, ...result });
  }),
);

apiRouter.post(
  '/simulator/echo',
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      simulatedChannel?: Exclude<ChannelType, 'simulator'>;
      userId?: string;
      displayName?: string;
      text?: string;
    };
    const simulatedChannel: Exclude<ChannelType, 'simulator'> =
      body.simulatedChannel === 'whatsapp' || body.simulatedChannel === 'telegram'
        ? body.simulatedChannel
        : 'messenger';
    const userId = (body.userId ?? `sim_${simulatedChannel}_parent_1`).trim();
    const text = (
      body.text ?? 'Chào anh/chị, nhân sự Pythaverse đã nhận thông tin và phản hồi trực tiếp qua Meta Business Suite ạ.'
    ).trim();

    const result = await handleIncomingMessage({
      channel: 'simulator',
      simulatedChannel,
      externalUserId: userId,
      displayName: (body.displayName ?? `Phụ huynh Test (${simulatedChannel})`).trim(),
      text,
      externalMessageId: `sim_echo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      timestampMs: Date.now(),
      isEcho: true,
      echoMetadata: 'meta_business_suite_manual',
    });

    res.json({ ok: true, ...result });
  }),
);

apiRouter.post(
  '/assist/draft',
  requireAuthOrBridgeKey,
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      platform?: string;
      threadId?: string;
      displayName?: string;
      parentName?: string;
      threadUrl?: string;
      parentProfile?: unknown;
      messages?: Array<{ role?: string; text?: string; externalMessageId?: string; imageDataUrl?: string; images?: unknown[] }>;
      questionText?: string;
      imageDataUrl?: string;
      images?: unknown[];
      instruction?: string;
    };

    const list = Array.isArray(body.messages) ? body.messages : [];
    const images = collectInboundImages(
      body.images ?? list[list.length - 1]?.images,
      body.imageDataUrl ?? list[list.length - 1]?.imageDataUrl,
    );
    const questionText = (body.questionText ?? '').trim();
    const lastText =
      questionText ||
      (list[list.length - 1]?.text ?? '').trim() ||
      (images.length > 0 ? '[Phụ huynh gửi hình ảnh]' : '');
    if (!lastText) {
      throw new HttpError(400, 'Vui lòng cung cấp nội dung hoặc hình ảnh của phụ huynh để AI soạn nháp.');
    }

    const platform = normalizePlatform(body.platform);
    const threadId =
      (body.threadId ?? '').trim() || `assist_${platform}_${Buffer.from(lastText).toString('base64').slice(0, 12)}`;
    const displayName = (body.displayName ?? body.parentName ?? '').trim() || `Khách ${platform}`;
    const extId = `assist_${platform}_${threadId}_${Buffer.from(lastText).toString('base64url').slice(0, 20)}`;

    const ingested = await handleIncomingMessage(
      {
        channel: 'extension',
        simulatedChannel: platform,
        externalUserId: threadId,
        displayName,
        threadUrl: body.threadUrl ?? null,
        parentProfile: sanitizeParentProfile(body.parentProfile),
        text: lastText,
        images,
        externalMessageId: extId,
        timestampMs: Date.now(),
      },
      { immediate: true },
    );

    let draftRecord = ingested.draft;
    if (body.instruction?.trim()) {
      draftRecord = await generateDraftForConversation(ingested.conversation.id, body.instruction.trim());
    } else if (!draftRecord) {
      const existingDrafts = await repository.listDrafts(ingested.conversation.id, 5);
      draftRecord = existingDrafts.find((d) => d.status === 'pending');
      if (!draftRecord) {
        draftRecord = await generateDraftForConversation(ingested.conversation.id);
      }
    }

    const faqs = await repository.listFaqs();
    res.json({
      ok: true,
      conversationId: ingested.conversation.id,
      draftId: draftRecord.id,
      draft: {
        draftReply: draftRecord.draftText,
        citations: draftRecord.citations,
        confidence: draftRecord.confidence,
        needsHumanAttention: draftRecord.needsHumanAttention,
        attentionReason: draftRecord.attentionReason,
        detectedLanguage: draftRecord.detectedLanguage,
        aiEngine: draftRecord.aiEngine,
      },
      faqCount: faqs.length,
    });
  }),
);

function verifyBridgeKey(req: AuthenticatedRequest, _res: Response, next: NextFunction): void {
  if (!config.bridgeApiKey) {
    next();
    return;
  }
  if (req.currentUser) {
    next();
    return;
  }
  const provided = (req.header('x-bridge-key') ?? '').trim();
  if (provided !== config.bridgeApiKey) {
    next(new HttpError(403, 'Sai hoặc thiếu X-Bridge-Key cho Extension Bridge.'));
    return;
  }
  next();
}

function normalizePlatform(raw: string | undefined): PlatformType {
  const s = (raw ?? '').toLowerCase();
  if (s.includes('whatsapp')) return 'whatsapp';
  if (s.includes('telegram')) return 'telegram';
  if (s.includes('zalo')) return 'zalo';
  return 'messenger';
}

apiRouter.get(
  '/bridge/admin-key',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req: Request, res: Response) => {
    res.json({
      ok: true,
      bridgeApiKey: config.bridgeApiKey,
      required: Boolean(config.bridgeApiKey),
      extension: await getExtensionBridgeStatus(),
    });
  }),
);

apiRouter.post(
  '/bridge/heartbeat',
  verifyBridgeKey,
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { platform?: string; tabUrl?: string };
    await recordExtensionHeartbeat(body.platform ?? 'Meta Business Suite', body.tabUrl ?? null);
    const status = await getExtensionBridgeStatus();
    broadcastEvent('bridge_status', status);
    res.json({ ok: true, ...status });
  }),
);

function normalizeComparableText(raw: string): string {
  return raw
    .replace(/\u200b/g, '')
    .replace(/\s+/g, ' ')
    .replace(/(\.\.\.|…)+$/g, '')
    .trim()
    .toLowerCase();
}

function matchesExistingMessage(
  existing: MessageRecord,
  incomingRole: string,
  incomingText: string,
  incomingExtId: string,
): boolean {
  if (existing.externalMessageId && existing.externalMessageId === incomingExtId) {
    return true;
  }
  const incomingDir = incomingRole === 'staff' ? 'outbound' : 'inbound';
  if (existing.direction !== incomingDir) {
    return false;
  }
  const existingExtId = existing.externalMessageId || '';
  const isSidebarPair = existingExtId.startsWith('ext_sb_') || incomingExtId.startsWith('ext_sb_');
  if (!isSidebarPair && existingExtId && incomingExtId) {
    // Distinguish explicit repeat occurrences (e.g. _n2) from the first occurrence
    if (/_n\d+$/.test(incomingExtId) || /_n\d+$/.test(existingExtId)) {
      return false;
    }
  }
  const a = normalizeComparableText(existing.text);
  const b = normalizeComparableText(incomingText);
  if (!a || !b) return false;
  if (a === b) return true;
  if (isSidebarPair) {
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    if (shorter.length >= 6 && longer.startsWith(shorter)) {
      return true;
    }
  }
  return false;
}

apiRouter.post(
  '/bridge/incoming',
  verifyBridgeKey,
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      platform?: string;
      threadId?: string;
      displayName?: string;
      threadUrl?: string;
      parentProfile?: unknown;
      syncMode?: 'thread_snapshot' | 'sidebar_preview';
      isNearBottom?: boolean;
      forceResync?: boolean;
      messages?: Array<{
        externalMessageId?: string;
        role?: string;
        text?: string;
        imageDataUrl?: string;
        images?: unknown[];
        timestampMs?: number;
      }>;
      immediate?: boolean;
    };

    const threadId = (body.threadId ?? '').trim();
    if (!threadId) {
      throw new HttpError(400, 'Thiếu threadId cho /api/bridge/incoming.');
    }

    const platform = normalizePlatform(body.platform);
    const displayName = (body.displayName ?? '').trim() || `Khách ${platform} (${threadId.slice(-6)})`;
    const incomingList = Array.isArray(body.messages) ? body.messages : [];
    if (incomingList.length === 0) {
      throw new HttpError(400, 'Danh sách messages rỗng.');
    }

    await recordExtensionHeartbeat(body.platform ?? platform, body.threadUrl ?? null);

    let ingestedCount = 0;
    let skippedCount = 0;
    let lastResult: Awaited<ReturnType<typeof handleIncomingMessage>> | null = null;
    const baseNow = Date.now();
    const bridgeProfile = sanitizeParentProfile(body.parentProfile);

    const cleanedList: Array<{
      extId: string;
      role: 'parent' | 'staff';
      text: string;
      images: IncomingImagePayload[];
      timestampMs?: number;
    }> = [];

    for (const item of incomingList) {
      const images = collectInboundImages(item?.images, item?.imageDataUrl);
      const text = (item?.text ?? '').trim() || (images.length > 0 ? '[Phụ huynh gửi hình ảnh]' : '');
      const extId = (item?.externalMessageId ?? '').trim();
      if (!text || !extId) {
        skippedCount += 1;
        continue;
      }
      cleanedList.push({
        extId,
        role: item?.role === 'staff' ? 'staff' : 'parent',
        text,
        images,
        timestampMs:
          typeof item?.timestampMs === 'number' && Number.isFinite(item.timestampMs) && item.timestampMs > 0
            ? item.timestampMs
            : undefined,
      });
    }

    if (cleanedList.length === 0) {
      res.status(200).json({ ok: true, conversationId: null, ingestedCount: 0, skippedCount, draft: null });
      return;
    }

    const existingConv = await repository.findConversationByExternalUser('extension', threadId);
    const existingMessages = existingConv ? await repository.listMessages(existingConv.id, 60) : [];
    const mode =
      body.syncMode ??
      (cleanedList.length === 1 && cleanedList[0].extId.startsWith('ext_sb_') ? 'sidebar_preview' : 'thread_snapshot');

    const ingestItem = async (
      item: (typeof cleanedList)[number],
      timestampMs: number,
      opts: { immediate?: boolean; skipDraft?: boolean; isHistoricalBackfill?: boolean },
    ) => {
      const result = await handleIncomingMessage(
        {
          channel: 'extension',
          simulatedChannel: platform,
          externalUserId: threadId,
          displayName,
          threadUrl: body.threadUrl ?? null,
          parentProfile: bridgeProfile,
          text: item.text,
          images: item.images,
          externalMessageId: item.extId,
          timestampMs,
          isEcho: item.role === 'staff',
          echoMetadata: 'extension_dom_sync',
        },
        opts,
      );
      lastResult = result;
      if (result.deduplicated) {
        skippedCount += 1;
      } else {
        ingestedCount += 1;
      }
    };

    if (mode === 'sidebar_preview') {
      const recentSlice = existingMessages.slice(-6);
      for (let i = 0; i < cleanedList.length; i += 1) {
        const item = cleanedList[i];
        const isLast = i === cleanedList.length - 1;
        if (recentSlice.some((em) => matchesExistingMessage(em, item.role, item.text, item.extId))) {
          skippedCount += 1;
          continue;
        }
        await ingestItem(
          item,
          item.timestampMs ?? baseNow - (cleanedList.length - 1 - i) * 500,
          {
            skipDraft: !isLast,
            immediate: isLast ? (body.immediate ?? true) : false,
          },
        );
      }
    } else if (existingMessages.length > 0) {
      let lastKnownIdx = -1;
      const matchedByIdx = new Map<number, MessageRecord>();
      for (let i = 0; i < cleanedList.length; i += 1) {
        const item = cleanedList[i];
        const matched =
          existingMessages.find((em) => em.externalMessageId === item.extId) ||
          existingMessages.find((em) => matchesExistingMessage(em, item.role, item.text, item.extId));
        if (matched) {
          lastKnownIdx = i;
          matchedByIdx.set(i, matched);
        }
      }

      if (lastKnownIdx >= 0) {
        const earliestExistingMs = existingMessages.reduce(
          (min, m) => Math.min(min, Date.parse(m.createdAt) || baseNow),
          baseNow,
        );
        const canBackfillInitialHistory = existingMessages.length <= 2;

        for (let i = 0; i <= lastKnownIdx; i += 1) {
          const item = cleanedList[i];
          const matched = matchedByIdx.get(i);
          if (matched) {
            if (matched.externalMessageId?.startsWith('ext_sb_') && !item.extId.startsWith('ext_sb_')) {
              await repository.upgradeMessageFromSidebarPreview(matched.id, item.text, item.extId);
            }
            if (
              item.images.length > 0 &&
              (!Array.isArray(matched.metadata?.images) || matched.metadata.images.length === 0)
            ) {
              const updatedMsg = await repository.attachImagesToMessage(matched.id, item.images);
              if (updatedMsg) {
                broadcastEvent('message_created', { conversationId: matched.conversationId, message: updatedMsg });
              }
            }
            skippedCount += 1;
          } else if (canBackfillInitialHistory && i < lastKnownIdx) {
            await ingestItem(
              item,
              earliestExistingMs - (lastKnownIdx - i) * 1000,
              { skipDraft: true, isHistoricalBackfill: true },
            );
          } else {
            skippedCount += 1;
          }
        }

        const newTail = cleanedList.slice(lastKnownIdx + 1);
        if (newTail.length === 0) {
          const updatedConv = await repository.upsertConversation({
            channel: 'extension',
            externalUserId: threadId,
            displayName,
            simulatedChannel: platform,
            threadUrl: body.threadUrl ?? null,
            parentProfile: bridgeProfile,
            skipTouch: true,
          });
          broadcastEvent('conversation_updated', { conversation: updatedConv });
          res.status(200).json({
            ok: true,
            conversationId: updatedConv.id,
            ingestedCount,
            skippedCount,
            draft: null,
          });
          return;
        }

        for (let k = 0; k < newTail.length; k += 1) {
          const item = newTail[k];
          const isLast = k === newTail.length - 1;
          await ingestItem(
            item,
            item.timestampMs ?? baseNow - (newTail.length - 1 - k) * 500,
            {
              skipDraft: !isLast,
              immediate: isLast ? (body.immediate ?? true) : false,
            },
          );
        }
      } else if (body.isNearBottom === false) {
        skippedCount += cleanedList.length;
        res.status(200).json({
          ok: true,
          conversationId: existingConv!.id,
          ingestedCount: 0,
          skippedCount,
          draft: null,
        });
        return;
      } else {
        for (let i = 0; i < cleanedList.length; i += 1) {
          const item = cleanedList[i];
          const isLast = i === cleanedList.length - 1;
          await ingestItem(
            item,
            item.timestampMs ?? baseNow - (cleanedList.length - 1 - i) * 500,
            {
              skipDraft: !isLast,
              immediate: isLast ? (body.immediate ?? true) : false,
            },
          );
        }
      }
    } else {
      for (let i = 0; i < cleanedList.length; i += 1) {
        const item = cleanedList[i];
        const isLast = i === cleanedList.length - 1;
        await ingestItem(
          item,
          item.timestampMs ?? baseNow - (cleanedList.length - 1 - i) * 500,
          {
            skipDraft: !isLast,
            immediate: isLast ? (body.immediate ?? true) : false,
          },
        );
      }
    }

    const finalRes = lastResult as Awaited<ReturnType<typeof handleIncomingMessage>> | null;
    if (ingestedCount > 0) {
      console.log(
        `[Bridge] Synced ${ingestedCount} new msg(s) from ${platform} (${displayName}) -> conv #${finalRes?.conversation.id ?? existingConv?.id}`,
      );
    }

    res.status(200).json({
      ok: true,
      conversationId: finalRes?.conversation.id ?? existingConv?.id ?? null,
      ingestedCount,
      skippedCount,
      draft: finalRes?.draft ?? null,
    });
  }),
);

apiRouter.get(
  '/bridge/outbox',
  verifyBridgeKey,
  asyncHandler(async (req: Request, res: Response) => {
    const platform = typeof req.query.platform === 'string' ? normalizePlatform(req.query.platform) : undefined;
    const rawItems = await repository.listBridgeOutbox('queued', platform);
    const allMediaIds = Array.from(new Set(rawItems.flatMap((i) => i.mediaIds ?? [])));
    const mediaAssets = allMediaIds.length > 0 ? await repository.getMediaAssetsByIds(allMediaIds) : [];
    const mediaById = new Map(mediaAssets.map((m) => [m.id, m]));
    const items = rawItems.map((item) => ({
      ...item,
      mediaItems: (item.mediaIds ?? [])
        .map((id) => mediaById.get(id))
        .filter((m): m is NonNullable<typeof m> => Boolean(m))
        .map((m) => ({
          id: m.id,
          name: m.name,
          mimeType: m.mimeType,
          url: m.url,
        })),
    }));
    res.json({ ok: true, items });
  }),
);

apiRouter.post(
  '/bridge/outbox/:id/ack',
  verifyBridgeKey,
  asyncHandler(async (req: Request, res: Response) => {
    const id = parseIdParam(req.params.id);
    const body = (req.body ?? {}) as { status?: string; errorMessage?: string };
    const status = body.status as Exclude<BridgeOutboxStatus, 'queued'>;
    if (status !== 'sent' && status !== 'filled' && status !== 'failed') {
      throw new HttpError(400, 'Trạng thái ack phải là sent, filled hoặc failed.');
    }
    const item = await ackBridgeOutbox(id, status, body.errorMessage ?? null);
    res.json({ ok: true, item });
  }),
);
