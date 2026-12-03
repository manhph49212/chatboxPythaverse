import type {
  AiDraftResult,
  ApprovedFaqRecord,
  Citation,
  KnowledgeDocumentRecord,
  MediaAssetRecord,
  MessageRecord,
} from '../types.js';
import { loadKnowledgeBase } from './knowledge.js';

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

function detectLanguage(text: string): 'vi' | 'en' {
  if (/[ăâđêôơưàáạảãèéẹẻẽìíịỉĩòóọỏõùúụủũỳýỵỷỹ]/i.test(text)) {
    return 'vi';
  }
  const norm = normalizeText(text);
  const viHints = ['con toi', 'bao nhieu', 'le phi', 'thi dau', 'the le', 'bang dau', 'phu huynh', 'hoc sinh', 'robot', 'giup', 'xin chao'];
  const viCount = viHints.filter((h) => norm.includes(h)).length;
  const enHints = ['how ', 'what ', 'when ', 'where ', 'can my', 'child', 'team', 'fee', 'register', 'rule', 'category', 'hello', 'hi '];
  const enCount = enHints.filter((h) => norm.includes(h)).length;
  return enCount > viCount ? 'en' : 'vi';
}

function detectEscalation(queryNorm: string): string | null {
  const checks: Array<{ patterns: string[]; reason: string }> = [
    {
      patterns: ['hoan phi', 'hoan tien', 'bao luu', 'huy dang ky', 'refund', 'cancel registration'],
      reason: 'Câu hỏi liên quan hoàn lệ phí / bảo lưu / hủy đăng ký — không có trong thể lệ quốc tế, cần nhân sự Pythaverse quyết định.',
    },
    {
      patterns: ['vong loai viet nam', 'vong viet nam', 'le phi viet nam', 'tai viet nam', 'vietnam national'],
      reason: 'Trang airoc.vn và bộ tài liệu hiện chỉ công bố thông tin Vòng Chung kết Quốc tế; lịch/lệ phí riêng của Vòng Quốc gia Việt Nam cần nhân sự Pythaverse bổ sung.',
    },
    {
      patterns: ['bao nhieu thanh vien', 'may nguoi mot doi', 'may hoc sinh', 'team size', 'ghep doi', 'thi ca nhan'],
      reason: 'Hạng mục Open ghi rõ 2–4 học sinh/đội, nhưng số lượng thành viên mỗi đội ở hạng mục Regular phụ thuộc quy định BTC địa phương (ROC) — cần nhân sự xác nhận thêm.',
    },
    {
      patterns: ['tre han', 'qua han', 'gia han', 'doi thanh vien', 'thay thanh vien', 'bi om', 'ngoai le', 'late registration'],
      reason: 'Yêu cầu ngoại lệ (gia hạn, thay đổi thành viên, sự cố cá nhân) cần Ban Tổ chức xem xét trực tiếp.',
    },
    {
      patterns: ['gia bo', 'mua robot', 'mua leanbot', 'gia leanbot', 'khoi go gia'],
      reason: 'Giá bán cụ thể của bộ Leanbot và bộ khối gỗ tại Việt Nam do nhà phân phối địa phương cung cấp — chưa niêm yết trong thể lệ.',
    },
  ];

  for (const item of checks) {
    if (item.patterns.some((p) => queryNorm.includes(p))) {
      return item.reason;
    }
  }
  return null;
}

const KEYWORD_SYNONYMS: Record<string, string[]> = {
  tuoi: ['explorer', 'creator', 'innovator', 'master', 'open', '6', '9', '12', '15', '18', '20', 'bang dau'],
  age: ['explorer', 'creator', 'innovator', 'master', 'open', 'category'],
  phi: ['usd', '200', '280', '380', 'uob', 'thanh toan', 'le phi', 'fee'],
  fee: ['usd', '200', '280', '380', 'registration', 'payment'],
  hong: ['reset', 'continue', 'stop', '2 robot', '1 trong 2', 'clarification'],
  fail: ['reset', 'continue', 'stop', 'dual', 'clarification'],
  may_bay: ['xach tay', 'ky gui', 'pin', '20 vien', 'noi bai', 'air travel'],
  bay: ['xach tay', 'ky gui', 'pin', '20 vien', 'noi bai'],
  flight: ['hand carry', 'checked', 'battery', 'batteries', 'noi bai'],
  diem: ['45', '160', '100', '150', '40', 'normalized', 'crl', 'containment', 'neutralization'],
  score: ['45', '160', '100', '150', '40', 'normalized', 'crl'],
  giai: ['300', '200', '100', '450', '150', 'champion', 'cup', 'chung nhan'],
  lich: ['28/11', '29/11', 'phu tho', 'viet tri', '17/11', '08/11'],
  schedule: ['28', '29', 'nov', 'phu tho'],
  open: ['13', '20', '2-4', 'leanbot', '17/11', 'report', 'video', 'poster', 'gian hang'],
  bluetooth: ['quarantine', 'cach ly', 'thao'],
  che_sang: ['a4', 'tay', 'light', 'quét mau'],
  nguoi_moi: ['free challenge', 'robot rescue', 'trinh duyet', 'chua biet lap trinh'],
  beginner: ['free challenge', 'robot rescue', 'browser', 'no prior coding'],
};

export function matchSuggestedMedia(queryNorm: string, mediaAssets: MediaAssetRecord[]): number[] {
  if (!mediaAssets || mediaAssets.length === 0) return [];
  const wantsImage =
    /\b(anh|hinh|hinh anh|xem|mau|so do|san|poster|ban do|map|photo|picture|image|diagram|look like)\b/.test(
      queryNorm,
    );
  const tokens = queryNorm
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !['anh', 'hinh', 'cho', 'xem', 'xin', 'gui', 'minh', 'em', 'voi', 'nao'].includes(t));

  const scored = mediaAssets
    .map((asset) => {
      const hay = normalizeText(`${asset.name} ${asset.category} ${asset.tags} ${asset.description}`);
      let score = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) {
          score += normalizeText(asset.name).includes(tok) ? 3 : 2;
        }
      }
      return { id: asset.id, score };
    })
    .filter((s) => (wantsImage ? s.score >= 2 : s.score >= 4))
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, 2).map((s) => s.id);
}

export function generateFallbackDraft(
  messages: MessageRecord[],
  faqs: ApprovedFaqRecord[],
  reviewerInstruction?: string,
  mediaAssets: MediaAssetRecord[] = [],
  dynamicDocs: KnowledgeDocumentRecord[] = [],
): AiDraftResult {
  const { sections } = loadKnowledgeBase();
  const inboundTexts = messages
    .filter((m) => m.direction === 'inbound')
    .slice(-3)
    .map((m) => m.text);
  const latestQuery = inboundTexts.join('\n').trim() || messages[messages.length - 1]?.text || '';
  const queryNorm = normalizeText(latestQuery);
  const lang = detectLanguage(latestQuery);
  const escalationReason = detectEscalation(queryNorm);

  // Check approved FAQs first
  const queryTokens = queryNorm
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);

  const expandedTokens = new Set<string>(queryTokens);
  for (const token of queryTokens) {
    for (const [key, syns] of Object.entries(KEYWORD_SYNONYMS)) {
      if (token.includes(key) || key.includes(token)) {
        syns.forEach((s) => expandedTokens.add(s));
      }
    }
  }
  if (queryNorm.includes('may bay') || queryNorm.includes('hang khong') || queryNorm.includes('pin')) {
    KEYWORD_SYNONYMS.may_bay.forEach((s) => expandedTokens.add(s));
  }
  if (queryNorm.includes('chua biet') || queryNorm.includes('moi bat dau')) {
    KEYWORD_SYNONYMS.nguoi_moi.forEach((s) => expandedTokens.add(s));
  }

  let matchedFaq: ApprovedFaqRecord | null = null;
  let bestFaqScore = 0;
  for (const faq of faqs) {
    const faqNorm = normalizeText(`${faq.question} ${faq.answer}`);
    let score = 0;
    for (const tok of expandedTokens) {
      if (faqNorm.includes(tok)) score += 1;
    }
    if (score > bestFaqScore && score >= 2) {
      bestFaqScore = score;
      matchedFaq = faq;
    }
  }

  const dynamicSections = dynamicDocs
    .filter((d) => d.isActive && d.content.trim().length > 0)
    .flatMap((doc) => {
      const paras = doc.content.split(/\n{2,}/);
      const chunks: string[] = [];
      let cur = '';
      for (const p of paras) {
        if (cur.length + p.length > 900 && cur.length > 0) {
          chunks.push(cur);
          cur = p;
        } else {
          cur = cur ? `${cur}\n${p}` : p;
        }
      }
      if (cur) chunks.push(cur);
      return chunks.map((chunk, idx) => ({
        id: `dyn_${doc.id}_${idx}`,
        title: `[Tài liệu mới: ${doc.title}]`,
        content: chunk,
        isDynamic: true,
        priority: doc.priority,
      }));
    });

  const staticSections = sections
    .filter((s) => !s.title.startsWith('0.'))
    .map((s) => ({ ...s, isDynamic: false, priority: 0 }));

  const scoredSections = [...dynamicSections, ...staticSections]
    .map((sec) => {
      const secNorm = normalizeText(`${sec.title}\n${sec.content}`);
      let tokenHits = 0;
      let score = 0;
      for (const tok of expandedTokens) {
        if (secNorm.includes(tok)) {
          tokenHits += 1;
          score += sec.title.toLowerCase().includes(tok) ? 3 : 1;
        }
      }
      if (sec.isDynamic && tokenHits >= 2) {
        score += 4 + Math.min(3, Math.floor(sec.priority / 100));
      }
      return { sec, score };
    })
    .sort((a, b) => b.score - a.score);

  const topSections = scoredSections.filter((s) => s.score > 0).slice(0, 2);
  const citations: Citation[] = [];

  if (matchedFaq) {
    citations.push({
      source: `FAQ chuẩn Pythaverse #${matchedFaq.id}`,
      excerpt: matchedFaq.answer.slice(0, 220),
    });
  }

  for (const { sec } of topSections) {
    const cleanLines = sec.content
      .split('\n')
      .map((l) => l.replace(/^[*\-\s]+/, '').trim())
      .filter((l) => l.length > 15 && !l.startsWith('| :---'))
      .slice(0, 3)
      .join(' | ');
    citations.push({
      source: sec.title,
      excerpt: cleanLines.slice(0, 260),
    });
  }

  let draftReply = '';
  if (matchedFaq) {
    draftReply =
      lang === 'en'
        ? `Hello, this is Pythaverse support for AIROC 2026. ${matchedFaq.answer}`
        : `Chào anh/chị ạ, em bên bộ phận tư vấn Pythaverse hỗ trợ giải AIROC 2026. ${matchedFaq.answer}`;
  } else if (topSections.length > 0) {
    const cleanSummary = topSections
      .map(({ sec }) => {
        const cleanTitle = sec.title
          .replace(/`\[[^\]]+\]`/g, '')
          .replace(/\[[^\]]+\]/g, '')
          .replace(/[*_`#]/g, '')
          .replace(/^\d+(\.\d+)?\.?\s*/, '')
          .trim();
        const lines = sec.content
          .split('\n')
          .map((l) =>
            l
              .replace(/`\[[^\]]+\]`/g, '')
              .replace(/\[[^\]]+\]/g, '')
              .replace(/\*\*(.*?)\*\*/g, '$1')
              .replace(/\*(.*?)\*/g, '$1')
              .replace(/`([^`]*)`/g, '$1')
              .replace(/[*_`]/g, '')
              .replace(/\(\s*,?\s*\)/g, '')
              .replace(/^[\s*\-•]+/, '')
              .replace(/\s{2,}/g, ' ')
              .trim(),
          )
          .filter((l) => l.length > 12 && !l.startsWith('|'))
          .slice(0, 3)
          .join(' ');
        return `${cleanTitle}: ${lines}`;
      })
      .join('\n');

    if (lang === 'en') {
      draftReply =
        `Hello, I am from the Pythaverse advisory team for AIROC 2026.\n` +
        `${cleanSummary}`;
    } else {
      draftReply =
        `Chào anh/chị ạ, em bên bộ phận tư vấn Pythaverse hỗ trợ giải AIROC 2026.\n` +
        `${cleanSummary}`;
    }
  } else {
    draftReply =
      lang === 'en'
        ? `Hello, I am from the Pythaverse advisory team for AIROC 2026. Could you share your child's age or category (Explorer, Creator, Innovator, Master, or Open) so I can give you the exact information?`
        : `Chào anh/chị ạ, em bên bộ phận tư vấn Pythaverse hỗ trợ giải AIROC 2026. Anh/chị cho em xin thêm độ tuổi của bé hoặc bảng đấu mình quan tâm để em tư vấn đúng trọng tâm nhé.`;
  }

  const hasInboundImage = messages
    .filter((m) => m.direction === 'inbound')
    .slice(-3)
    .some((m) => Array.isArray(m.metadata?.images) && m.metadata.images.length > 0);
  const suggestedMediaIds = matchSuggestedMedia(queryNorm, mediaAssets);

  if (hasInboundImage && topSections.length === 0 && !matchedFaq) {
    draftReply =
      lang === 'en'
        ? 'Hello, I am from the Pythaverse advisory team for AIROC 2026. I have received your image and our technical support team will inspect the details and get back to you shortly.'
        : 'Chào anh/chị ạ, em đã nhận được hình ảnh anh/chị gửi. Em xin chuyển hình ảnh cho bộ phận kỹ thuật của Pythaverse kiểm tra kỹ và phản hồi anh/chị ngay ạ.';
  }

  const effectiveEscalationReason =
    topSections[0]?.sec.isDynamic && topSections[0].score >= 6 ? null : escalationReason;

  if (effectiveEscalationReason) {
    draftReply +=
      lang === 'en'
        ? `\nOur coordinator will check this specific detail and follow up with you shortly.`
        : `\nRiêng phần thông tin chưa có trong thể lệ chung, em xin phép chuyển bộ phận phụ trách kiểm tra và báo lại anh/chị ngay ạ.`;
  }

  if (reviewerInstruction) {
    draftReply += `\nGhi chú duyệt: ${reviewerInstruction}`;
  }

  const confidence = effectiveEscalationReason || hasInboundImage
    ? 'low'
    : topSections.length > 0 && topSections[0].score >= 4
      ? 'high'
      : 'medium';

  const imageAttentionNote = hasInboundImage
    ? 'Phụ huynh có đính kèm hình ảnh (chế độ Local Fallback không phân tích ảnh trực tiếp — cần Gemini API hoặc nhân sự xem ảnh).'
    : null;

  return {
    draftReply,
    citations,
    suggestedMediaIds,
    confidence,
    needsHumanAttention: Boolean(effectiveEscalationReason || hasInboundImage || topSections.length === 0),
    attentionReason:
      imageAttentionNote ??
      effectiveEscalationReason ??
      (topSections.length === 0 ? 'Chưa tìm thấy điều khoản khớp rõ ràng trong kho tài liệu; người duyệt cần kiểm tra trước khi gửi.' : null),
    detectedLanguage: lang,
    aiEngine: 'local-fallback',
  };
}
