import { config } from '../config.js';
import { repository } from '../db/repository.js';
import { getChannelAdapter } from '../channels/registry.js';
import { generateAiDraft } from '../ai/gemini.js';
import { broadcastEvent } from './realtime.js';
import { releaseConversation } from './presence.js';
import { extractProfileFromText } from './profile-extractor.js';
import { mergeParentProfile } from '../db/repository.js';
import type {
  ApprovedFaqRecord,
  BridgeOutboxItem,
  BridgeOutboxStatus,
  ConversationRecord,
  DraftRecord,
  MessageRecord,
  NormalizedIncomingMessage,
} from '../types.js';

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

const debounceTimers = new Map<number, NodeJS.Timeout>();

export function clearAllDebounceTimers(): void {
  for (const timer of debounceTimers.values()) {
    clearTimeout(timer);
  }
  debounceTimers.clear();
}

export async function handleIncomingMessage(
  msg: NormalizedIncomingMessage,
  options?: { immediate?: boolean; skipDraft?: boolean; isHistoricalBackfill?: boolean },
): Promise<{
  deduplicated: boolean;
  conversation: ConversationRecord;
  message?: MessageRecord;
  draft?: DraftRecord;
}> {
  const existingMsg = await repository.findMessageByExternalId(msg.externalMessageId);
  if (existingMsg) {
    const conv = (await repository.getConversationById(existingMsg.conversationId))!;
    return { deduplicated: true, conversation: conv, message: existingMsg };
  }

  const isHistorical = Boolean(options?.isHistoricalBackfill);
  const skipDraft = Boolean(options?.skipDraft) || isHistorical;
  const timestampIso = new Date(msg.timestampMs || Date.now()).toISOString();

  if (msg.isEcho) {
    const conversation = await repository.upsertConversation({
      channel: msg.channel,
      externalUserId: msg.externalUserId,
      displayName: msg.displayName,
      simulatedChannel: msg.simulatedChannel ?? null,
      threadUrl: msg.threadUrl ?? null,
      preview: msg.text.slice(0, 140),
      incrementUnread: false,
      updatedAt: timestampIso,
      skipTouch: isHistorical,
    });

    let cancelled: DraftRecord[] = [];
    if (!isHistorical) {
      const pendingTimer = debounceTimers.get(conversation.id);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        debounceTimers.delete(conversation.id);
      }

      cancelled = await repository.markPendingDraftsStatus(
        conversation.id,
        'cancelled_by_native_reply',
        'Tự động hủy do nhân sự đã trả lời trực tiếp trên ứng dụng gốc.',
      );
    }

    const echoImages = Array.isArray(msg.images)
      ? msg.images
          .filter((img) => img && typeof img.mimeType === 'string' && typeof img.dataBase64 === 'string' && img.dataBase64.length > 0)
          .slice(0, 3)
      : [];
    const echoMeta: Record<string, unknown> = { echoMetadata: msg.echoMetadata ?? null };
    if (echoImages.length > 0) {
      echoMeta.images = echoImages;
    }

    const savedMsg = await repository.insertMessage({
      conversationId: conversation.id,
      direction: 'outbound',
      senderType: 'human_native',
      text: msg.text.trim() || (echoImages.length > 0 ? '[Nhân sự gửi hình ảnh]' : ''),
      externalMessageId: msg.externalMessageId,
      metadata: echoMeta,
      createdAt: timestampIso,
      skipConversationTouch: isHistorical,
    });

    const refreshedConv = (await repository.getConversationById(conversation.id))!;
    broadcastEvent('message_created', { conversationId: conversation.id, message: savedMsg });
    for (const d of cancelled) {
      broadcastEvent('draft_updated', { conversationId: conversation.id, draft: d });
    }
    broadcastEvent('conversation_updated', { conversation: refreshedConv });

    return { deduplicated: false, conversation: refreshedConv, message: savedMsg };
  }

  const extractedProfile = extractProfileFromText(msg.text);
  const combinedProfile = mergeParentProfile(extractedProfile, msg.parentProfile, false);
  const resolvedDisplayName =
    msg.displayName && !/^(User |Khách |Phụ huynh \()/.test(msg.displayName)
      ? msg.displayName
      : combinedProfile?.parentName || msg.displayName;

  const inboundImages = Array.isArray(msg.images)
    ? msg.images
        .filter((img) => img && typeof img.mimeType === 'string' && typeof img.dataBase64 === 'string' && img.dataBase64.length > 0)
        .slice(0, 3)
    : [];
  const messageText = msg.text.trim() || (inboundImages.length > 0 ? '[Phụ huynh gửi hình ảnh]' : '');
  const inboundMetadata: Record<string, unknown> = {};
  if (msg.simulatedChannel) inboundMetadata.simulatedChannel = msg.simulatedChannel;
  if (inboundImages.length > 0) inboundMetadata.images = inboundImages;

  const conversation = await repository.upsertConversation({
    channel: msg.channel,
    externalUserId: msg.externalUserId,
    displayName: resolvedDisplayName,
    simulatedChannel: msg.simulatedChannel ?? null,
    threadUrl: msg.threadUrl ?? null,
    parentProfile: combinedProfile,
    inboundAt: isHistorical ? null : timestampIso,
    preview: messageText.slice(0, 140),
    incrementUnread: !isHistorical,
    updatedAt: timestampIso,
    skipTouch: isHistorical,
  });

  const savedMsg = await repository.insertMessage({
    conversationId: conversation.id,
    direction: 'inbound',
    senderType: 'parent',
    text: messageText,
    externalMessageId: msg.externalMessageId,
    metadata: Object.keys(inboundMetadata).length > 0 ? inboundMetadata : null,
    createdAt: timestampIso,
    skipConversationTouch: isHistorical,
  });

  let outdated: DraftRecord[] = [];
  if (!isHistorical) {
    outdated = await repository.markPendingDraftsStatus(
      conversation.id,
      'outdated',
      'Phụ huynh nhắn thêm tin mới trước khi bản nháp này được duyệt.',
    );
  }

  const refreshedConv = (await repository.getConversationById(conversation.id))!;
  broadcastEvent('message_created', { conversationId: conversation.id, message: savedMsg });
  for (const d of outdated) {
    broadcastEvent('draft_updated', { conversationId: conversation.id, draft: d });
  }
  broadcastEvent('conversation_updated', { conversation: refreshedConv });

  if (skipDraft) {
    return { deduplicated: false, conversation: refreshedConv, message: savedMsg };
  }

  const existingTimer = debounceTimers.get(conversation.id);
  if (existingTimer) {
    clearTimeout(existingTimer);
    debounceTimers.delete(conversation.id);
  }

  if (options?.immediate || config.isServerless) {
    const draft = await generateDraftForConversation(conversation.id);
    return {
      deduplicated: false,
      conversation: (await repository.getConversationById(conversation.id))!,
      message: savedMsg,
      draft,
    };
  }

  const delayMs = msg.channel === 'simulator' ? config.simulatorDebounceMs : config.debounceMs;
  const timer = setTimeout(() => {
    debounceTimers.delete(conversation.id);
    void generateDraftForConversation(conversation.id).catch((err) => {
      console.error(`[HITL] Failed to generate draft for conversation ${conversation.id}:`, err);
    });
  }, delayMs);
  debounceTimers.set(conversation.id, timer);

  return { deduplicated: false, conversation: refreshedConv, message: savedMsg };
}

export async function generateDraftForConversation(
  conversationId: number,
  reviewerInstruction?: string,
): Promise<DraftRecord> {
  const conv = await repository.getConversationById(conversationId);
  if (!conv) {
    throw new HttpError(404, `Không tìm thấy hội thoại #${conversationId}`);
  }

  const outdated = await repository.markPendingDraftsStatus(
    conversationId,
    'outdated',
    reviewerInstruction
      ? 'Đã thay thế bằng bản nháp viết lại theo yêu cầu người duyệt.'
      : 'Đã thay thế bằng bản nháp mới hơn.',
  );
  for (const d of outdated) {
    broadcastEvent('draft_updated', { conversationId, draft: d });
  }

  const latestBefore = await repository.getLatestInboundMessage(conversationId);
  const [messages, faqs, mediaAssets, dynamicDocs] = await Promise.all([
    repository.listMessages(conversationId, 20),
    repository.listFaqs(),
    repository.listMediaAssets(),
    repository.listKnowledgeDocuments({ activeOnly: true }),
  ]);

  const aiResult = await generateAiDraft(messages, faqs, reviewerInstruction, mediaAssets, dynamicDocs);

  // Race-condition guard: if parent sent a newer message while AI was generating, mark this draft outdated
  const latestAfter = await repository.getLatestInboundMessage(conversationId);
  const supersededWhileGenerating =
    latestBefore && latestAfter && latestAfter.id !== latestBefore.id;

  const draft = await repository.createDraft({
    conversationId,
    triggerMessageId: latestBefore?.id ?? null,
    draftText: aiResult.draftReply,
    citations: aiResult.citations,
    suggestedMediaIds: aiResult.suggestedMediaIds ?? [],
    confidence: aiResult.confidence,
    needsHumanAttention: aiResult.needsHumanAttention,
    attentionReason: aiResult.attentionReason,
    detectedLanguage: aiResult.detectedLanguage,
    aiEngine: aiResult.aiEngine,
    status: supersededWhileGenerating ? 'outdated' : 'pending',
  });

  const refreshedConv = (await repository.getConversationById(conversationId))!;
  broadcastEvent('draft_created', { conversationId, draft });
  broadcastEvent('conversation_updated', { conversation: refreshedConv });

  return draft;
}

function check24HourWindow(conv: ConversationRecord): void {
  const adapter = getChannelAdapter(conv.channel);
  if (adapter.replyWindowHours === null || conv.channel === 'simulator') {
    return;
  }
  if (!conv.lastInboundAt) {
    return;
  }
  const lastInboundMs = Date.parse(conv.lastInboundAt);
  if (!Number.isFinite(lastInboundMs)) {
    return;
  }
  const elapsedHours = (Date.now() - lastInboundMs) / (1000 * 60 * 60);
  if (elapsedHours > adapter.replyWindowHours) {
    throw new HttpError(
      400,
      `Đã quá cửa sổ ${adapter.replyWindowHours} giờ của ${conv.channel === 'messenger' ? 'Facebook Messenger' : 'WhatsApp'} kể từ tin nhắn cuối của phụ huynh. Theo chính sách Meta, không thể gửi tin trả lời thường qua API; vui lòng liên hệ trực tiếp hoặc dùng Template.`,
    );
  }
}

export async function approveAndSendDraft(
  draftId: number,
  input?: {
    editedText?: string;
    reviewerName?: string;
    saveAsFaq?: boolean;
    faqQuestion?: string;
    mediaIds?: number[];
  },
): Promise<{
  draft: DraftRecord;
  outboundMessage: MessageRecord;
  faq?: ApprovedFaqRecord;
  deliveryNote?: string;
}> {
  const draft = await repository.getDraftById(draftId);
  if (!draft) {
    throw new HttpError(404, `Không tìm thấy bản nháp #${draftId}`);
  }
  if (draft.status !== 'pending') {
    throw new HttpError(
      409,
      `Bản nháp #${draftId} đang ở trạng thái "${draft.status}", không thể duyệt lại (có thể phụ huynh vừa nhắn tin mới hoặc bản nháp đã được xử lý).`,
    );
  }

  const conv = await repository.getConversationById(draft.conversationId);
  if (!conv) {
    throw new HttpError(404, `Không tìm thấy hội thoại #${draft.conversationId}`);
  }

  const finalText = (input?.editedText ?? draft.draftText).trim();
  if (!finalText) {
    throw new HttpError(400, 'Nội dung tin nhắn gửi đi không được để trống.');
  }

  check24HourWindow(conv);

  const requestedMediaIds = Array.isArray(input?.mediaIds) ? input.mediaIds : [];
  const validMediaAssets =
    requestedMediaIds.length > 0 ? await repository.getMediaAssetsByIds(requestedMediaIds) : [];
  const approvedMediaIds = validMediaAssets.map((a) => a.id);

  const adapter = getChannelAdapter(conv.channel);
  const sendResult = await adapter.sendMessage(conv.externalUserId, finalText);

  const wasEdited = finalText !== draft.draftText.trim();
  const sentAt = new Date().toISOString();
  const updatedDraft = (await repository.updateDraftOutcome(draft.id, {
    status: wasEdited ? 'edited_and_sent' : 'approved',
    finalText,
    reviewerName: input?.reviewerName?.trim() || 'Pythaverse Reviewer',
    sentAt,
  }))!;

  const outboundMetadata: Record<string, unknown> = {
    draftId: draft.id,
    wasEdited,
    reviewerName: updatedDraft.reviewerName,
    simulatedChannel: conv.simulatedChannel,
    mediaIds: approvedMediaIds,
  };

  let outboxItem: BridgeOutboxItem | undefined;
  if (conv.channel === 'extension') {
    outboxItem = await repository.enqueueBridgeOutbox({
      conversationId: conv.id,
      draftId: draft.id,
      platform: conv.simulatedChannel ?? 'messenger',
      externalUserId: conv.externalUserId,
      displayName: conv.displayName,
      threadUrl: conv.threadUrl,
      text: finalText,
      mediaIds: approvedMediaIds,
    });
    outboundMetadata.outboxId = outboxItem.id;
    outboundMetadata.deliveryStatus = outboxItem.status;
  }

  const outboundMessage = await repository.insertMessage({
    conversationId: conv.id,
    direction: 'outbound',
    senderType: 'bot_approved',
    text: finalText,
    externalMessageId: sendResult.externalMessageId ?? null,
    metadata: outboundMetadata,
    createdAt: sentAt,
  });

  if (outboxItem) {
    broadcastEvent('outbox_updated', { conversationId: conv.id, item: outboxItem });
  }

  await repository.markConversationRead(conv.id);
  await releaseConversation(conv.id);

  let createdFaq: ApprovedFaqRecord | undefined;
  if (input?.saveAsFaq) {
    const triggerMsg = conv.id ? await repository.getLatestInboundMessage(conv.id) : null;
    const questionText = (input.faqQuestion ?? triggerMsg?.text ?? '').trim();
    if (questionText.length > 0) {
      createdFaq = await repository.createFaq({
        question: questionText,
        answer: finalText,
        sourceDraftId: draft.id,
        createdBy: updatedDraft.reviewerName,
      });
      broadcastEvent('faq_updated', { faq: createdFaq });
    }
  }

  const refreshedConv = (await repository.getConversationById(conv.id))!;
  broadcastEvent('draft_updated', { conversationId: conv.id, draft: updatedDraft });
  broadcastEvent('message_created', { conversationId: conv.id, message: outboundMessage });
  broadcastEvent('conversation_updated', { conversation: refreshedConv });

  return {
    draft: updatedDraft,
    outboundMessage,
    faq: createdFaq,
    deliveryNote: sendResult.note,
  };
}

export async function rejectDraft(
  draftId: number,
  reviewerName?: string,
  note?: string,
): Promise<DraftRecord> {
  const draft = await repository.getDraftById(draftId);
  if (!draft) {
    throw new HttpError(404, `Không tìm thấy bản nháp #${draftId}`);
  }
  if (draft.status !== 'pending') {
    throw new HttpError(409, `Bản nháp #${draftId} đang ở trạng thái "${draft.status}", không thể từ chối.`);
  }

  const updated = (await repository.updateDraftOutcome(draft.id, {
    status: 'rejected',
    reviewerName: reviewerName?.trim() || 'Pythaverse Reviewer',
    reviewerNote: note?.trim() || 'Người duyệt từ chối bản nháp.',
  }))!;

  const refreshedConv = (await repository.getConversationById(draft.conversationId))!;
  broadcastEvent('draft_updated', { conversationId: draft.conversationId, draft: updated });
  broadcastEvent('conversation_updated', { conversation: refreshedConv });
  return updated;
}

export async function sendManualReply(
  conversationId: number,
  text: string,
  reviewerName?: string,
  mediaIds: number[] = [],
): Promise<{ message: MessageRecord }> {
  const conv = await repository.getConversationById(conversationId);
  if (!conv) {
    throw new HttpError(404, `Không tìm thấy hội thoại #${conversationId}`);
  }
  const cleanMediaIds = Array.isArray(mediaIds)
    ? Array.from(new Set(mediaIds.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0))).slice(0, 3)
    : [];
  const selectedMedia =
    cleanMediaIds.length > 0 ? await repository.getMediaAssetsByIds(cleanMediaIds) : [];
  const validMediaIds = selectedMedia.map((m) => m.id);

  const cleanText = text.trim() || (validMediaIds.length > 0 ? '[Nhân sự gửi hình ảnh]' : '');
  if (!cleanText) {
    throw new HttpError(400, 'Nội dung tin nhắn hoặc ảnh đính kèm không được để trống.');
  }

  check24HourWindow(conv);

  const adapter = getChannelAdapter(conv.channel);
  const sendResult = await adapter.sendMessage(conv.externalUserId, cleanText);

  const cancelled = await repository.markPendingDraftsStatus(
    conv.id,
    'cancelled_by_native_reply',
    'Đã hủy vì nhân sự gửi phản hồi thủ công.',
  );

  const manualMetadata: Record<string, unknown> = {
    reviewerName: reviewerName?.trim() || 'Pythaverse Staff',
    simulatedChannel: conv.simulatedChannel,
  };
  if (validMediaIds.length > 0) {
    manualMetadata.mediaIds = validMediaIds;
  }

  let outboxItem: BridgeOutboxItem | undefined;
  if (conv.channel === 'extension') {
    outboxItem = await repository.enqueueBridgeOutbox({
      conversationId: conv.id,
      draftId: null,
      platform: conv.simulatedChannel ?? 'messenger',
      externalUserId: conv.externalUserId,
      displayName: conv.displayName,
      threadUrl: conv.threadUrl,
      text: cleanText,
      mediaIds: validMediaIds,
    });
    manualMetadata.outboxId = outboxItem.id;
    manualMetadata.deliveryStatus = outboxItem.status;
  }

  const message = await repository.insertMessage({
    conversationId: conv.id,
    direction: 'outbound',
    senderType: 'human_manual',
    text: cleanText,
    externalMessageId: sendResult.externalMessageId ?? null,
    metadata: manualMetadata,
  });

  if (outboxItem) {
    broadcastEvent('outbox_updated', { conversationId: conv.id, item: outboxItem });
  }

  await repository.markConversationRead(conv.id);
  await releaseConversation(conv.id);
  const refreshedConv = (await repository.getConversationById(conv.id))!;
  for (const d of cancelled) {
    broadcastEvent('draft_updated', { conversationId: conv.id, draft: d });
  }
  broadcastEvent('message_created', { conversationId: conv.id, message });
  broadcastEvent('conversation_updated', { conversation: refreshedConv });

  return { message };
}

export async function ackBridgeOutbox(
  outboxId: number,
  status: Exclude<BridgeOutboxStatus, 'queued'>,
  errorMessage?: string | null,
): Promise<BridgeOutboxItem> {
  const existing = await repository.getBridgeOutboxById(outboxId);
  if (!existing) {
    throw new HttpError(404, `Không tìm thấy outbox #${outboxId}`);
  }
  const updated = (await repository.updateBridgeOutboxStatus(outboxId, status, errorMessage ?? null))!;
  const conv = await repository.getConversationById(updated.conversationId);
  broadcastEvent('outbox_updated', { conversationId: updated.conversationId, item: updated });
  if (conv) {
    broadcastEvent('conversation_updated', { conversation: conv });
  }
  return updated;
}
