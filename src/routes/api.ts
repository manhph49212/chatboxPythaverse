import { Router, type NextFunction, type Request, type Response } from 'express';
import { config } from '../config.js';
import { getChannelsStatus } from '../channels/registry.js';
import { getExtensionBridgeStatus, recordExtensionHeartbeat } from '../channels/extension.js';
import { repository } from '../db/repository.js';
import { getKnowledgeSummary } from '../ai/knowledge.js';
import { generateAiDraft } from '../ai/gemini.js';
import { registerSseClient, broadcastEvent } from '../services/realtime.js';
import { claimConversation, getConversationClaim, releaseConversation } from '../services/presence.js';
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

apiRouter.get('/status', requireAuthOrBridgeKey, (_req: Request, res: Response) => {
  const stats = repository.getStats();
  const knowledge = getKnowledgeSummary();
  res.json({
    ok: true,
    ai: {
      geminiConfigured: Boolean(config.gemini.apiKey),
      model: config.gemini.model,
      useContextCache: config.gemini.useContextCache,
      mode: config.gemini.apiKey ? 'gemini' : 'local-fallback',
    },
    channels: getChannelsStatus(),
    stats,
    knowledge: {
      sectionCount: knowledge.sectionCount,
      charCount: knowledge.charCount,
      sourceCount: knowledge.sourceFiles.length,
    },
  });
});

apiRouter.get('/events', requireAuth, (req: Request, res: Response) => {
  registerSseClient(res);
  req.on('close', () => {
    res.end();
  });
});

apiRouter.get('/conversations', requireAuth, (req: Request, res: Response) => {
  const channel = typeof req.query.channel === 'string' ? req.query.channel : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const conversations = repository.listConversations({ channel, status, search }).map((c) => ({
    ...c,
    claimedBy: getConversationClaim(c.id),
  }));
  res.json({ conversations, stats: repository.getStats() });
});

apiRouter.get('/conversations/:id', requireAuth, (req: Request, res: Response) => {
  const id = parseIdParam(req.params.id);
  const conversation = repository.getConversationById(id);
  if (!conversation) {
    throw new HttpError(404, `Không tìm thấy hội thoại #${id}`);
  }
  repository.markConversationRead(id);
  const messages = repository.listMessages(id, 100);
  const drafts = repository.listDrafts(id, 25);
  const refreshed = repository.getConversationById(id)!;
  res.json({
    conversation: {
      ...refreshed,
      claimedBy: getConversationClaim(id),
    },
    messages,
    drafts,
  });
});

apiRouter.post('/conversations/:id/claim', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const id = parseIdParam(req.params.id);
  const conv = repository.getConversationById(id);
  if (!conv) {
    throw new HttpError(404, `Không tìm thấy hội thoại #${id}`);
  }
  const user = req.currentUser!;
  const claim = claimConversation(id, user);
  res.json({ ok: true, claimedBy: claim });
});

apiRouter.post('/conversations/:id/release', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const id = parseIdParam(req.params.id);
  releaseConversation(id, req.currentUser?.id);
  res.json({ ok: true });
});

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
    const existing = repository.getDraftById(id);
    if (!existing) {
      throw new HttpError(404, `Không tìm thấy bản nháp #${id}`);
    }
    const body = (req.body ?? {}) as { instruction?: string };
    const draft = await generateDraftForConversation(existing.conversationId, body.instruction);
    res.json({ ok: true, draft });
  }),
);

apiRouter.post('/drafts/:id/reject', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const id = parseIdParam(req.params.id);
  const body = (req.body ?? {}) as { reviewerName?: string; note?: string };
  const draft = rejectDraft(id, req.currentUser?.displayName || body.reviewerName, body.note);
  res.json({ ok: true, draft });
});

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

apiRouter.get('/faqs', requireAuthOrBridgeKey, (_req: Request, res: Response) => {
  res.json({ faqs: repository.listFaqs() });
});

apiRouter.post('/faqs', requireAuthOrBridgeKey, (req: AuthenticatedRequest, res: Response) => {
  const body = (req.body ?? {}) as { question?: string; answer?: string; createdBy?: string };
  if (!body.question?.trim() || !body.answer?.trim()) {
    throw new HttpError(400, 'Cần nhập đầy đủ cả câu hỏi và câu trả lời chuẩn.');
  }
  const faq = repository.createFaq({
    question: body.question,
    answer: body.answer,
    createdBy: req.currentUser?.displayName || body.createdBy?.trim() || 'Pythaverse Staff',
  });
  broadcastEvent('faq_updated', { faq });
  res.status(201).json({ ok: true, faq });
});

apiRouter.delete('/faqs/:id', requireAuth, (req: Request, res: Response) => {
  const id = parseIdParam(req.params.id);
  const deleted = repository.deleteFaq(id);
  if (!deleted) {
    throw new HttpError(404, `Không tìm thấy FAQ #${id}`);
  }
  broadcastEvent('faq_updated', { deletedId: id });
  res.json({ ok: true });
});

apiRouter.get('/knowledge', requireAuth, (_req: Request, res: Response) => {
  res.json(getKnowledgeSummary());
});

apiRouter.get('/users', requireAuth, requireAdmin, (_req: Request, res: Response) => {
  res.json({ users: repository.listUsers() });
});

apiRouter.post('/users', requireAuth, requireAdmin, (req: Request, res: Response) => {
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
  if (repository.findUserByUsername(username)) {
    throw new HttpError(409, `Tên đăng nhập "${username}" đã tồn tại.`);
  }

  const user = repository.createUser({
    username,
    displayName,
    role,
    passwordHash: hashPassword(password),
  });
  res.status(201).json({ ok: true, user });
});

apiRouter.delete('/users/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  const id = parseIdParam(req.params.id);
  if (req.currentUser?.id === id) {
    throw new HttpError(400, 'Không thể tự xóa tài khoản đang đăng nhập.');
  }
  const deleted = repository.deleteUser(id);
  if (!deleted) {
    throw new HttpError(404, `Không tìm thấy nhân sự #${id}`);
  }
  res.json({ ok: true });
});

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
    const text = (body.text ?? 'Chào anh/chị, nhân sự Pythaverse đã nhận thông tin và phản hồi trực tiếp qua Meta Business Suite ạ.').trim();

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
    const threadId = (body.threadId ?? '').trim() || `assist_${platform}_${Buffer.from(lastText).toString('base64').slice(0, 12)}`;
    const displayName = (body.displayName ?? body.parentName ?? '').trim() || `Khách ${platform}`;
    const extId = `assist_${platform}_${threadId}_${Buffer.from(lastText).toString('base64url').slice(0, 20)}`;

    const ingested = await handleIncomingMessage(
      {
        channel: 'extension',
        simulatedChannel: platform,
        externalUserId: threadId,
        displayName,
        threadUrl: body.threadUrl ?? null,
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
      const existingDrafts = repository.listDrafts(ingested.conversation.id, 5);
      draftRecord = existingDrafts.find((d) => d.status === 'pending');
      if (!draftRecord) {
        draftRecord = await generateDraftForConversation(ingested.conversation.id);
      }
    }

    const faqs = repository.listFaqs();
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

apiRouter.get('/bridge/admin-key', requireAuth, requireAdmin, (_req: Request, res: Response) => {
  res.json({
    ok: true,
    bridgeApiKey: config.bridgeApiKey,
    required: Boolean(config.bridgeApiKey),
    extension: getExtensionBridgeStatus(),
  });
});

apiRouter.post('/bridge/heartbeat', verifyBridgeKey, (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { platform?: string; tabUrl?: string };
  recordExtensionHeartbeat(body.platform ?? 'Meta Business Suite', body.tabUrl ?? null);
  const status = getExtensionBridgeStatus();
  broadcastEvent('bridge_status', status);
  res.json({ ok: true, ...status });
});

apiRouter.post(
  '/bridge/incoming',
  verifyBridgeKey,
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      platform?: string;
      threadId?: string;
      displayName?: string;
      threadUrl?: string;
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

    recordExtensionHeartbeat(body.platform ?? platform, body.threadUrl ?? null);

    let ingestedCount = 0;
    let skippedCount = 0;
    let lastResult: Awaited<ReturnType<typeof handleIncomingMessage>> | null = null;
    const baseNow = Date.now();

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
          text,
          externalMessageId: extId,
          timestampMs: baseNow - (incomingList.length - 1 - i) * 500,
          isEcho: item.role === 'staff',
          echoMetadata: 'extension_dom_sync',
        },
        {
          // Only trigger immediate drafting on the newest message if requested (default true for responsive dashboard)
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
      console.log(`[Bridge] Synced ${ingestedCount} new msg(s) from ${platform} (${displayName}) -> conv #${lastResult?.conversation.id}`);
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

apiRouter.get('/bridge/outbox', verifyBridgeKey, (req: Request, res: Response) => {
  const platform = typeof req.query.platform === 'string' ? normalizePlatform(req.query.platform) : undefined;
  const items = repository.listBridgeOutbox('queued', platform);
  res.json({ ok: true, items });
});

apiRouter.post('/bridge/outbox/:id/ack', verifyBridgeKey, (req: Request, res: Response) => {
  const id = parseIdParam(req.params.id);
  const body = (req.body ?? {}) as { status?: string; errorMessage?: string };
  const status = body.status as Exclude<BridgeOutboxStatus, 'queued'>;
  if (status !== 'sent' && status !== 'filled' && status !== 'failed') {
    throw new HttpError(400, 'Trạng thái ack phải là sent, filled hoặc failed.');
  }
  const item = ackBridgeOutbox(id, status, body.errorMessage ?? null);
  res.json({ ok: true, item });
});
