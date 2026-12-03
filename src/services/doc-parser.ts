import zlib from 'node:zlib';
import { config } from '../config.js';

const MAX_UPLOAD_BYTES = 3_600_000;
const MAX_EXTRACTED_CHARS = 120_000;

function decodeBase64DataUrl(raw: string): { mimeType: string; buffer: Buffer } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) {
    throw new Error('Dữ liệu file không đúng định dạng base64 Data URL.');
  }
  const mimeType = match[1].toLowerCase().trim();
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.byteLength === 0) {
    throw new Error('File tải lên rỗng.');
  }
  if (buffer.byteLength > MAX_UPLOAD_BYTES) {
    throw new Error('File vượt quá giới hạn 3.5MB. Vui lòng nén nhỏ hơn hoặc copy dán nội dung trực tiếp.');
  }
  return { mimeType, buffer };
}

function decodeXmlEntities(xml: string): string {
  return xml
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function normalizeExtractedText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\u200b/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_EXTRACTED_CHARS);
}

function extractZipEntries(zipBuf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  const minScan = Math.max(0, zipBuf.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= minScan; i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('File DOCX không hợp lệ (không tìm thấy cấu trúc ZIP).');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  let cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  for (let idx = 0; idx < totalEntries && cdOffset + 46 <= zipBuf.length; idx += 1) {
    if (zipBuf.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const method = zipBuf.readUInt16LE(cdOffset + 10);
    const compressedSize = zipBuf.readUInt32LE(cdOffset + 20);
    const nameLen = zipBuf.readUInt16LE(cdOffset + 28);
    const extraLen = zipBuf.readUInt16LE(cdOffset + 30);
    const commentLen = zipBuf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cdOffset + 42);
    const name = zipBuf.toString('utf8', cdOffset + 46, cdOffset + 46 + nameLen);
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (!/^word\/(document|header\d*|footer\d*|footnotes)\.xml$/i.test(name)) {
      continue;
    }
    if (localHeaderOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      continue;
    }
    const lfNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lfExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfNameLen + lfExtraLen;
    const compressedSlice = zipBuf.subarray(dataStart, dataStart + compressedSize);

    if (method === 0) {
      entries.set(name, compressedSlice);
    } else if (method === 8) {
      entries.set(name, zlib.inflateRawSync(compressedSlice));
    }
  }

  return entries;
}

function extractTextFromDocxBuffer(buf: Buffer): string {
  const entries = extractZipEntries(buf);
  const xmlOrder = Array.from(entries.keys()).sort((a, b) => {
    if (a.toLowerCase() === 'word/document.xml') return -1;
    if (b.toLowerCase() === 'word/document.xml') return 1;
    return a.localeCompare(b);
  });

  if (xmlOrder.length === 0) {
    throw new Error('Không tìm thấy nội dung word/document.xml trong file DOCX.');
  }

  const parts: string[] = [];
  for (const key of xmlOrder) {
    const rawXml = entries.get(key)!.toString('utf8');
    const withBreaks = rawXml
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tr>/g, '\n')
      .replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<\/w:tc>/g, ' | ')
      .replace(/<w:tab[^>]*\/>/g, ' ');
    const stripped = withBreaks.replace(/<[^>]+>/g, '');
    const decoded = decodeXmlEntities(stripped);
    const cleaned = normalizeExtractedText(decoded);
    if (cleaned) parts.push(cleaned);
  }

  return normalizeExtractedText(parts.join('\n\n'));
}

function extractReadablePdfFallback(buf: Buffer): string {
  const chunks: string[] = [];
  const rawStr = buf.toString('latin1');
  const collectTextOperators = (src: string) => {
    const matches = src.match(/\(([^()\\]{3,240})\)/g) || [];
    for (const m of matches) {
      const inner = m.slice(1, -1).trim();
      if (/[a-zA-Z0-9]{2,}/.test(inner)) {
        chunks.push(inner);
      }
    }
  };

  collectTextOperators(rawStr);
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(rawStr)) !== null && chunks.join(' ').length < 20_000) {
    try {
      const inflated = zlib.inflateSync(Buffer.from(match[1], 'latin1'));
      collectTextOperators(inflated.toString('utf8'));
    } catch {
      // Ignore non-deflate streams (images/fonts)
    }
  }
  return normalizeExtractedText(chunks.join(' '));
}

async function extractViaGeminiMultimodal(mimeType: string, base64Data: string, fileName: string): Promise<string> {
  if (!config.gemini.apiKey) {
    throw new Error('Chưa cấu hình GEMINI_API_KEY.');
  }

  const candidateModels = Array.from(
    new Set([config.gemini.model, ...config.gemini.fallbackModels].filter(Boolean)),
  );
  const prompt = [
    `Hãy trích xuất TOÀN BỘ nội dung chữ, bảng biểu, mốc thời gian, lệ phí, quy định và liên kết có trong tài liệu "${fileName}".`,
    'Giữ nguyên ngôn ngữ gốc (tiếng Việt hoặc tiếng Anh), trình bày rõ ràng theo từng mục và dòng, KHÔNG tóm tắt hay bỏ sót số liệu quan trọng.',
  ].join('\n');

  let lastErr = 'Không đọc được tài liệu bằng Gemini.';
  for (const modelName of candidateModels) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        modelName,
      )}:generateContent?key=${encodeURIComponent(config.gemini.apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { text: prompt },
                { inlineData: { mimeType, data: base64Data } },
              ],
            },
          ],
          generationConfig: { temperature: 0.1 },
        }),
      });
      if (!res.ok) {
        lastErr = `Gemini HTTP ${res.status}`;
        continue;
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = normalizeExtractedText(data.candidates?.[0]?.content?.parts?.[0]?.text || '');
      if (text.length >= 10) {
        return text;
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(lastErr);
}

export async function extractTextFromUploadedFile(input: {
  fileName: string;
  fileDataUrl: string;
}): Promise<{ text: string; method: string }> {
  const fileName = (input.fileName || 'tai-lieu').trim();
  const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  const { mimeType, buffer } = decodeBase64DataUrl(input.fileDataUrl);

  if (
    ext === 'txt' ||
    ext === 'md' ||
    ext === 'csv' ||
    ext === 'json' ||
    mimeType.startsWith('text/') ||
    mimeType === 'application/json'
  ) {
    let raw = buffer.toString('utf8');
    if (ext === 'html' || ext === 'htm' || mimeType === 'text/html') {
      raw = raw
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<\/(p|div|li|tr|h[1-6]|br)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');
    }
    const text = normalizeExtractedText(raw);
    if (!text) throw new Error('File văn bản không có nội dung chữ.');
    return { text, method: 'utf8-text' };
  }

  if (
    ext === 'docx' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const text = extractTextFromDocxBuffer(buffer);
    if (!text) throw new Error('File DOCX không chứa văn bản đọc được.');
    return { text, method: 'docx-xml' };
  }

  const isPdf = ext === 'pdf' || mimeType === 'application/pdf';
  const isImage =
    ['jpg', 'jpeg', 'png', 'webp'].includes(ext) ||
    ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(mimeType);

  if (isPdf || isImage) {
    const effectiveMime = isPdf ? 'application/pdf' : mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;
    if (config.gemini.apiKey) {
      try {
        const text = await extractViaGeminiMultimodal(effectiveMime, buffer.toString('base64'), fileName);
        return { text, method: isPdf ? 'gemini-pdf' : 'gemini-ocr' };
      } catch (err) {
        if (!isPdf) {
          throw new Error(
            `Không đọc được chữ từ ảnh (${err instanceof Error ? err.message : 'lỗi AI'}). Bạn hãy nhập hoặc dán nội dung trực tiếp.`,
          );
        }
      }
    }
    if (isPdf) {
      const fallback = extractReadablePdfFallback(buffer);
      if (fallback.length >= 20) {
        return { text: fallback, method: 'pdf-text-fallback' };
      }
      throw new Error(
        'PDF dạng ảnh/nén cần cấu hình GEMINI_API_KEY để AI đọc trực tiếp, hoặc bạn hãy mở PDF copy nội dung dán vào ô bên dưới.',
      );
    }
    throw new Error('Cần GEMINI_API_KEY để đọc chữ từ ảnh thông báo, hoặc bạn có thể nhập trực tiếp nội dung vào ô.');
  }

  throw new Error(
    `Chưa hỗ trợ định dạng "${ext || mimeType}". Hãy dùng file .txt, .md, .docx, .pdf, ảnh (.jpg/.png), hoặc dán nội dung trực tiếp.`,
  );
}
