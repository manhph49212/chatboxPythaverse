import { Router, type NextFunction, type Request, type Response } from 'express';
import { config } from '../config.js';
import { getChannelsStatus } from '../channels/registry.js';
import { getExtensionBridgeStatus, recordExtensionHeartbeat } from '../channels/extension.js';
import { getDatabaseInfo } from '../db/database.js';
import { repository } from '../db/repository.js';
import { sanitizeParentProfile } from '../services/profile-extractor.js';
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
import type { BridgeOutboxStatus, ChannelType, PlatformType, UserRole } from '../types.js';

export const apiRouter = Router();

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
      messages,
      drafts,
    });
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
    };
    const result = await approveAndSendDraft(id, {
      ...body,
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
    const body = (req.body ?? {}) as { text?: string; reviewerName?: string };
    const result = await sendManualReply(id, body.text ?? '', req.currentUser?.displayName || body.reviewerName);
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

apiRouter.get('/knowledge', requireAuth, (_req: Request, res: Response) => {
  res.json(getKnowledgeSummary());
});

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
      immediate?: boolean;
    };

    const text = (body.text ?? '').trim();
    if (!text) {
      throw new HttpError(400, 'Vui lòng nhập nội dung tin nhắn giả lập.');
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
      messages?: Array<{ role?: string; text?: string; externalMessageId?: string }>;
      questionText?: string;
      instruction?: string;
    };

    const questionText = (body.questionText ?? '').trim();
    const list = Array.isArray(body.messages) ? body.messages : [];
    const lastText = questionText || (list[list.length - 1]?.text ?? '').trim();
    if (!lastText) {
      throw new HttpError(400, 'Vui lòng cung cấp nội dung tin nhắn của phụ huynh để AI soạn nháp.');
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
      messages?: Array<{ externalMessageId?: string; role?: string; text?: string }>;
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

    for (let i = 0; i < incomingList.length; i += 1) {
      const item = incomingList[i];
      const text = (item?.text ?? '').trim();
      const extId = (item?.externalMessageId ?? '').trim();
      if (!text || !extId) {
        skippedCount += 1;
        continue;
      }

      const isLast = i === incomingList.length - 1;
      const result = await handleIncomingMessage(
        {
          channel: 'extension',
          simulatedChannel: platform,
          externalUserId: threadId,
          displayName,
          threadUrl: body.threadUrl ?? null,
          parentProfile: bridgeProfile,
          text,
          externalMessageId: extId,
          timestampMs: baseNow - (incomingList.length - 1 - i) * 500,
          isEcho: item.role === 'staff',
          echoMetadata: 'extension_dom_sync',
        },
        {
          immediate: isLast ? (body.immediate ?? true) : false,
        },
      );

      lastResult = result;
      if (result.deduplicated) {
        skippedCount += 1;
      } else {
        ingestedCount += 1;
      }
    }

    if (ingestedCount > 0) {
      console.log(
        `[Bridge] Synced ${ingestedCount} new msg(s) from ${platform} (${displayName}) -> conv #${lastResult?.conversation.id}`,
      );
    }

    res.status(200).json({
      ok: true,
      conversationId: lastResult?.conversation.id ?? null,
      ingestedCount,
      skippedCount,
      draft: lastResult?.draft ?? null,
    });
  }),
);

apiRouter.get(
  '/bridge/outbox',
  verifyBridgeKey,
  asyncHandler(async (req: Request, res: Response) => {
    const platform = typeof req.query.platform === 'string' ? normalizePlatform(req.query.platform) : undefined;
    const items = await repository.listBridgeOutbox('queued', platform);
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
