import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import type { ApprovedFaqRecord, KnowledgeDocumentRecord, MediaAssetRecord } from '../types.js';

export interface KnowledgeSection {
  id: string;
  title: string;
  content: string;
}

let cachedMarkdown: string | null = null;
let cachedSections: KnowledgeSection[] = [];

export function loadKnowledgeBase(forceReload = false): { markdown: string; sections: KnowledgeSection[] } {
  if (cachedMarkdown !== null && !forceReload) {
    return { markdown: cachedMarkdown, sections: cachedSections };
  }

  if (!fs.existsSync(config.knowledgePath)) {
    throw new Error(`Knowledge base file not found at ${config.knowledgePath}`);
  }

  const markdown = fs.readFileSync(config.knowledgePath, 'utf8');
  const lines = markdown.split(/\r?\n/);
  const sections: KnowledgeSection[] = [];
  let currentTitle = 'Tổng quan AIROC 2026';
  let currentLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith('## ') || line.startsWith('### ')) {
      if (currentLines.join('\n').trim().length > 0) {
        sections.push({
          id: `sec_${sections.length + 1}`,
          title: currentTitle,
          content: currentLines.join('\n').trim(),
        });
      }
      currentTitle = line.replace(/^#{2,3}\s+/, '').trim();
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }

  if (currentLines.join('\n').trim().length > 0) {
    sections.push({
      id: `sec_${sections.length + 1}`,
      title: currentTitle,
      content: currentLines.join('\n').trim(),
    });
  }

  cachedMarkdown = markdown;
  cachedSections = sections;
  return { markdown, sections };
}

export function formatApprovedFaqsForPrompt(faqs: ApprovedFaqRecord[]): string {
  if (faqs.length === 0) {
    return 'Chưa có FAQ bổ sung nào được nhân sự Pythaverse lưu.';
  }
  return faqs
    .slice(0, 40)
    .map((f, idx) => `FAQ #${idx + 1}\n- Câu hỏi: ${f.question}\n- Trả lời chuẩn đã duyệt: ${f.answer}`)
    .join('\n\n');
}

export function formatMediaCatalogForPrompt(assets: MediaAssetRecord[]): string {
  if (assets.length === 0) {
    return 'Chưa có hình ảnh nào được tải lên Danh mục ảnh chuẩn.';
  }
  return assets
    .slice(0, 60)
    .map(
      (a) =>
        `[ID #${a.id}] Tên: ${a.name} | Danh mục: ${a.category} | Từ khóa: ${a.tags || 'không'} | Mô tả: ${a.description || 'không'}`,
    )
    .join('\n');
}

export function formatDynamicDocumentsForPrompt(docs: KnowledgeDocumentRecord[]): string {
  const active = docs
    .filter((d) => d.isActive && d.content.trim().length > 0)
    .sort((a, b) => b.priority - a.priority || b.updatedAt.localeCompare(a.updatedAt));
  if (active.length === 0) {
    return 'Chưa có tài liệu cập nhật bổ sung nào từ Quản trị viên trên Web.';
  }
  const MAX_BUDGET = 60_000;
  let used = 0;
  const blocks: string[] = [];
  for (const d of active) {
    const header = `[Tài liệu mới #${d.id} | Ưu tiên: ${d.priority} | Danh mục: ${d.category} | Cập nhật: ${d.updatedAt.slice(0, 10)}]\nTiêu đề: ${d.title}\nNội dung:\n`;
    const remain = MAX_BUDGET - used - header.length;
    if (remain < 200) break;
    const body = d.content.length > remain ? `${d.content.slice(0, remain)}...` : d.content;
    const block = `${header}${body}`;
    blocks.push(block);
    used += block.length + 2;
  }
  return blocks.join('\n\n');
}

export function getKnowledgeSummary() {
  const { markdown, sections } = loadKnowledgeBase();
  const sourcesDir = path.resolve(path.dirname(config.knowledgePath), 'sources');
  const sourceFiles = fs.existsSync(sourcesDir)
    ? fs.readdirSync(sourcesDir).filter((f) => f.endsWith('.txt')).sort()
    : [];

  return {
    path: config.knowledgePath,
    charCount: markdown.length,
    sectionCount: sections.length,
    sections: sections.map((s) => ({ id: s.id, title: s.title, charCount: s.content.length })),
    sourceFiles,
  };
}
