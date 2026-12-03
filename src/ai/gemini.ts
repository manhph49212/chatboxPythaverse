import { config } from '../config.js';
import type {
  AiDraftResult,
  ApprovedFaqRecord,
  Citation,
  ConfidenceLevel,
  KnowledgeDocumentRecord,
  MediaAssetRecord,
  MessageRecord,
} from '../types.js';
import {
  formatApprovedFaqsForPrompt,
  formatDynamicDocumentsForPrompt,
  formatMediaCatalogForPrompt,
  loadKnowledgeBase,
} from './knowledge.js';
import { generateFallbackDraft } from './fallback.js';

interface CachedKnowledgeState {
  cacheName: string;
  expiresAtMs: number;
  knowledgeHash: string;
}

let cachedKnowledge: CachedKnowledgeState | null = null;

function buildStaticKnowledgeInstruction(): string {
  const { markdown } = loadKnowledgeBase();
  return [
    'Bạn là nhân viên tư vấn của Pythaverse hỗ trợ phụ huynh và thí sinh về cuộc thi AIROC 2026: Synapse City.',
    'VAI TRÒ CỦA BẠN: Soạn câu trả lời nháp để nhân sự Pythaverse duyệt trước khi gửi qua Facebook Messenger / WhatsApp / Telegram.',
    '',
    'NGUYÊN TẮC BẮT BUỘC:',
    '1. CHÀO VÀ GIỚI THIỆU: Luôn mở đầu bằng lời chào lịch sự và giới thiệu ngắn gọn em là nhân viên tư vấn của Pythaverse hỗ trợ giải AIROC 2026 (ví dụ lượt đầu: "Chào anh/chị ạ, em là nhân viên tư vấn của Pythaverse hỗ trợ giải AIROC 2026."). Nếu lịch sử hội thoại đã có tin nhắn trả lời của Pythaverse trước đó thì chỉ cần chào ngắn gọn tự nhiên.',
    '2. KHÔNG BỊA THÔNG TIN: Chỉ trả lời dựa trên Tài liệu mới nhất trên Web, Kho Tri Thức AIROC 2026 và Danh sách FAQ chuẩn đã duyệt. Tuyệt đối không tự suy đoán lệ phí, ngày thi, số lượng hay chính sách không có trong tài liệu.',
    '3. NGẮN GỌN, ĐÁNH THẲNG VÀO TRỌNG TÂM: Trả lời trực tiếp đúng ý phụ huynh hỏi trong 2 đến 5 câu ngắn gọn, không lan man, không lặp lại câu hỏi.',
    '4. CHAT NHƯ NGƯỜI BÌNH THƯỜNG: Dùng giọng văn tự nhiên, gần gũi như nhân viên thật đang nhắn tin trên Messenger/WhatsApp/Telegram, xưng "em" - "anh/chị" (hoặc tiếng Anh tự nhiên nếu khách nhắn tiếng Anh).',
    '5. KHÔNG KÝ TỰ LINH TINH / KHÔNG MARKDOWN: Trong `draft_reply` TUYỆT ĐỐI KHÔNG dùng dấu *, **, #, `, _, •, ký tự bảng |, icon/emoji hay thẻ trích dẫn [Rulebook...]. Chỉ viết chữ thuần tự nhiên; phần trích dẫn nguồn chỉ đặt trong mảng `citations`.',
    '6. ƯU TIÊN TÀI LIỆU MỚI NHẤT: Mọi "Tài liệu mới nhất do Quản trị viên cập nhật trực tiếp trên Web" có ĐỘ ƯU TIÊN CAO NHẤT — nếu có điểm khác hoặc bổ sung so với Kho tri thức tĩnh cũ (như lịch thi mới, lệ phí mới, vòng Việt Nam), bắt buộc dùng theo tài liệu mới và ghi tên tài liệu đó vào `citations`. Ngoài ra tuân thủ Mục 0 (ví dụ Clarification 25/11/2026 ghi đè FAQ cũ).',
    '7. NGOÀI PHẠM VI TÀI LIỆU: Nếu hỏi về lệ phí/lịch Vòng Quốc gia Việt Nam riêng, số thành viên mỗi đội bảng Regular, hoàn/bảo lưu phí, đăng ký trễ/ngoại lệ, hoặc giá bán lẻ Leanbot/khối gỗ tại VN thì đặt `needs_human_attention = true`, ghi lý do vào `attention_reason`, và trong `draft_reply` chỉ nêu phần chắc chắn kèm câu hẹn bộ phận phụ trách kiểm tra và phản hồi lại ngay.',
    '8. PHÂN TÍCH ẢNH PHỤ HUYNH GỬI: Khi phụ huynh gửi hình ảnh (ví dụ robot bị lỗi, dây cắm, bo mạch, cảm biến, màn hình code, sân thi đấu, bảng điểm...), hãy quan sát kỹ chi tiết trong ảnh, giải thích rõ nguyên nhân có thể gặp và hướng dẫn cách kiểm tra/khắc phục cụ thể; nếu ảnh quá mờ hoặc lỗi phần cứng cần kỹ thuật viên kiểm tra thêm thì đặt `needs_human_attention = true`.',
    '9. GỢI Ý ẢNH TỪ DANH MỤC ẢNH CHUẨN: Dựa theo Tên, Danh mục, Từ khóa và Mô tả trong Danh mục ảnh chuẩn được cung cấp, nếu phụ huynh hỏi xin hình ảnh/sơ đồ/mẫu hoặc gửi ảnh minh họa giúp câu trả lời dễ hiểu hơn thì chọn tối đa 3 ID phù hợp nhất vào mảng `suggested_media_ids`; nếu không cần gửi ảnh thì để mảng rỗng `[]`. TUYỆT ĐỐI không bịa ID không có trong danh mục.',
    '',
    '=== KHO TRI THỨC CHÍNH THỨC AIROC 2026 ===',
    markdown,
  ].join('\n');
}

function sanitizeChatReply(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/gs, '$1')
    .replace(/__(.*?)__/gs, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[(Rulebook|Clarification|Announcement|Score Criteria|Open Rules|Open FAQ|Regular FAQ|Gameplay|Web)[^\]]*\]/gi, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[ \t]*[*•][ \t]+/gm, '')
    .replace(/[*`_~]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function getOrCreateGeminiCache(systemText: string): Promise<string | null> {
  if (!config.gemini.useContextCache || !config.gemini.apiKey) {
    return null;
  }
  const now = Date.now();
  const simpleHash = `${systemText.length}_${systemText.slice(0, 64)}`;
  if (cachedKnowledge && cachedKnowledge.knowledgeHash === simpleHash && cachedKnowledge.expiresAtMs > now + 60_000) {
    return cachedKnowledge.cacheName;
  }

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/cachedContents?key=${encodeURIComponent(
      config.gemini.apiKey,
    )}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: `models/${config.gemini.model}`,
        displayName: 'airoc-2026-knowledge-base',
        systemInstruction: { parts: [{ text: systemText }] },
        ttl: '3600s',
      }),
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as { name?: string; expireTime?: string };
    if (data.name) {
      cachedKnowledge = {
        cacheName: data.name,
        expiresAtMs: data.expireTime ? Date.parse(data.expireTime) : now + 3_500_000,
        knowledgeHash: simpleHash,
      };
      return data.name;
    }
  } catch {
    return null;
  }
  return null;
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    draft_reply: {
      type: 'STRING',
      description: 'Câu trả lời nháp hoàn chỉnh sẵn sàng gửi cho phụ huynh sau khi duyệt.',
    },
    suggested_media_ids: {
      type: 'ARRAY',
      items: { type: 'INTEGER' },
      description: 'Danh sách ID ảnh phù hợp từ Danh mục ảnh chuẩn để gợi ý đính kèm (tối đa 3), hoặc [] nếu không cần ảnh.',
    },
    citations: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          source: { type: 'STRING', description: 'Tên tài liệu và mục, ví dụ: Clarification 25/11 Q13' },
          excerpt: { type: 'STRING', description: 'Trích đoạn ngắn gọn chứng minh câu trả lời' },
        },
        required: ['source', 'excerpt'],
      },
    },
    confidence: {
      type: 'STRING',
      enum: ['high', 'medium', 'low'],
    },
    needs_human_attention: {
      type: 'BOOLEAN',
      description: 'true nếu thiếu thông tin trong thể lệ hoặc cần nhân sự Pythaverse quyết định.',
    },
    attention_reason: {
      type: 'STRING',
      nullable: true,
      description: 'Lý do cần người duyệt lưu ý (tiếng Việt), hoặc null nếu thông tin hoàn toàn rõ ràng.',
    },
    detected_language: {
      type: 'STRING',
      enum: ['vi', 'en'],
    },
  },
  required: [
    'draft_reply',
    'citations',
    'confidence',
    'needs_human_attention',
    'detected_language',
  ],
};

const TRANSIENT_HTTP_CODES = new Set([429, 500, 502, 503, 504]);
const NON_RETRYABLE_HTTP_CODES = new Set([400, 401, 403]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

function buildRequestBody(
  parts: GeminiPart[],
  staticSystemInstruction: string,
  cacheName: string | null,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    contents: [
      {
        role: 'user',
        parts,
      },
    ],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
    },
  };

  if (cacheName) {
    body.cachedContent = cacheName;
  } else {
    body.systemInstruction = {
      parts: [{ text: staticSystemInstruction }],
    };
  }
  return body;
}

function collectRecentInboundImages(messages: MessageRecord[]): Array<{ mimeType: string; data: string }> {
  const out: Array<{ mimeType: string; data: string }> = [];
  for (let i = messages.length - 1; i >= 0 && out.length < 3; i -= 1) {
    const m = messages[i];
    if (m.direction !== 'inbound') continue;
    const rawImgs = m.metadata?.images;
    if (!Array.isArray(rawImgs)) continue;
    for (const item of rawImgs) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as { mimeType?: unknown; dataBase64?: unknown };
      if (typeof obj.mimeType === 'string' && typeof obj.dataBase64 === 'string' && obj.dataBase64.length > 0) {
        out.unshift({ mimeType: obj.mimeType, data: obj.dataBase64 });
        if (out.length >= 3) break;
      }
    }
  }
  return out;
}

export async function generateAiDraft(
  messages: MessageRecord[],
  faqs: ApprovedFaqRecord[],
  reviewerInstruction?: string,
  mediaAssets: MediaAssetRecord[] = [],
  dynamicDocs: KnowledgeDocumentRecord[] = [],
): Promise<AiDraftResult> {
  if (!config.gemini.apiKey) {
    return generateFallbackDraft(messages, faqs, reviewerInstruction, mediaAssets, dynamicDocs);
  }

  const staticSystemInstruction = buildStaticKnowledgeInstruction();
  const cacheName = await getOrCreateGeminiCache(staticSystemInstruction);

  const recentMessages = messages.slice(-12);
  const transcript = recentMessages
    .map((m) => {
      const roleLabel =
        m.senderType === 'parent'
          ? 'PHỤ HUYNH'
          : m.senderType === 'bot_approved'
            ? 'PYTHAVERSE (ĐÃ DUYỆT)'
            : 'NHÂN SỰ PYTHAVERSE';
      const imgNote =
        Array.isArray(m.metadata?.images) && m.metadata.images.length > 0
          ? ` [Kèm ${m.metadata.images.length} hình ảnh bên dưới]`
          : '';
      return `[${m.createdAt}] ${roleLabel}: ${m.text}${imgNote}`;
    })
    .join('\n');

  const userPromptParts = [
    '=== TÀI LIỆU MỚI NHẤT DO QUẢN TRỊ VIÊN CẬP NHẬT TRỰC TIẾP TRÊN WEB (ƯU TIÊN CAO NHẤT — GHI ĐÈ TÀI LIỆU CŨ NẾU KHÁC) ===',
    formatDynamicDocumentsForPrompt(dynamicDocs),
    '',
    '=== DANH SÁCH FAQ CHUẨN ĐÃ ĐƯỢC NHÂN SỰ DUYỆT ===',
    formatApprovedFaqsForPrompt(faqs),
    '',
    '=== DANH MỤC ẢNH CHUẨN CÓ SẴN ===',
    formatMediaCatalogForPrompt(mediaAssets),
    '',
    '=== LỊCH SỬ HỘI THOẠI GẦN ĐÂY ===',
    transcript,
  ];

  if (reviewerInstruction && reviewerInstruction.trim().length > 0) {
    userPromptParts.push(
      '',
      '=== CHỈ DẪN VIẾT LẠI TỪ NGƯỜI DUYỆT ===',
      reviewerInstruction.trim(),
    );
  }

  userPromptParts.push(
    '',
    'Hãy soạn bản nháp trả lời tin nhắn (và hình ảnh nếu có) mới nhất của phụ huynh, đồng thời gợi ý suggested_media_ids nếu phù hợp, trả về đúng JSON theo schema.',
  );

  const userPrompt = userPromptParts.join('\n');
  const attachedImages = collectRecentInboundImages(recentMessages);
  const parts: GeminiPart[] = [
    { text: userPrompt },
    ...attachedImages.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.data } })),
  ];
  const validMediaIds = new Set(mediaAssets.map((a) => a.id));

  const candidateModels = Array.from(
    new Set([config.gemini.model, ...config.gemini.fallbackModels].filter(Boolean)),
  );

  let lastStatus: number | null = null;
  let lastErrorMsg = '';

  for (let modelIdx = 0; modelIdx < candidateModels.length; modelIdx += 1) {
    const modelName = candidateModels[modelIdx];
    const requestBody = buildRequestBody(
      parts,
      staticSystemInstruction,
      modelIdx === 0 ? cacheName : null,
    );
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      modelName,
    )}:generateContent?key=${encodeURIComponent(config.gemini.apiKey)}`;

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
        });
      } catch (err) {
        console.error('[Gemini] Network error generating draft:', err);
        const fallback = generateFallbackDraft(messages, faqs, reviewerInstruction, mediaAssets, dynamicDocs);
        fallback.needsHumanAttention = true;
        fallback.attentionReason = `Không kết nối được Gemini API; hệ thống dùng nháp trích xuất nội bộ. ${fallback.attentionReason ?? ''}`.trim();
        return fallback;
      }

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        lastStatus = response.status;
        lastErrorMsg = errText.slice(0, 200);

        if (NON_RETRYABLE_HTTP_CODES.has(response.status)) {
          console.error(`[Gemini] ${modelName} HTTP ${response.status} (non-retryable): ${lastErrorMsg}`);
          const fallback = generateFallbackDraft(messages, faqs, reviewerInstruction, mediaAssets, dynamicDocs);
          fallback.needsHumanAttention = true;
          fallback.attentionReason = `Gemini API lỗi cấu hình/key (${response.status}); hệ thống dùng nháp trích xuất nội bộ. ${fallback.attentionReason ?? ''}`.trim();
          return fallback;
        }

        if (TRANSIENT_HTTP_CODES.has(response.status) && attempt === 1) {
          console.warn(`[Gemini] ${modelName} HTTP ${response.status}, retrying in 1200ms...`);
          await sleep(1200);
          continue;
        }

        console.warn(`[Gemini] ${modelName} failed with HTTP ${response.status}; trying next fallback model if available.`);
        break;
      }

      try {
        const payload = (await response.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const rawJson = payload.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawJson) {
          throw new Error('Empty response text from Gemini');
        }

        const parsed = JSON.parse(rawJson) as {
          draft_reply: string;
          citations?: Citation[];
          suggested_media_ids?: unknown[];
          confidence?: ConfidenceLevel;
          needs_human_attention?: boolean;
          attention_reason?: string | null;
          detected_language?: 'vi' | 'en';
        };

        const suggestedMediaIds = Array.isArray(parsed.suggested_media_ids)
          ? Array.from(
              new Set(
                parsed.suggested_media_ids
                  .map((v) => Number(v))
                  .filter((id) => Number.isFinite(id) && validMediaIds.has(id)),
              ),
            ).slice(0, 3)
          : [];

        return {
          draftReply: sanitizeChatReply(parsed.draft_reply ?? ''),
          citations: Array.isArray(parsed.citations) ? parsed.citations : [],
          suggestedMediaIds,
          confidence: parsed.confidence ?? 'medium',
          needsHumanAttention: Boolean(parsed.needs_human_attention),
          attentionReason: parsed.attention_reason ?? null,
          detectedLanguage: parsed.detected_language === 'en' ? 'en' : 'vi',
          aiEngine: 'gemini',
        };
      } catch (err) {
        lastErrorMsg = err instanceof Error ? err.message : 'Invalid JSON from Gemini';
        console.warn(`[Gemini] ${modelName} parse error: ${lastErrorMsg}`);
        break;
      }
    }
  }

  console.error(`[Gemini] All models failed (last HTTP ${lastStatus ?? 'n/a'}): ${lastErrorMsg}`);
  const fallback = generateFallbackDraft(messages, faqs, reviewerInstruction, mediaAssets, dynamicDocs);
  fallback.needsHumanAttention = true;
  fallback.attentionReason = `Gemini API đang quá tải (${lastStatus ?? 'lỗi tạm thời'}) trên các model dự phòng; hệ thống dùng nháp trích xuất nội bộ. ${fallback.attentionReason ?? ''}`.trim();
  return fallback;
}
