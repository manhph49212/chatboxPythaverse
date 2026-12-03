import type { ParentProfile } from '../types.js';

const LOCATION_CANONICAL: Array<{ match: string; label: string }> = [
  { match: 'tp.hcm', label: 'TP.HCM' },
  { match: 'tphcm', label: 'TP.HCM' },
  { match: 'tp hcm', label: 'TP.HCM' },
  { match: 'ho chi minh', label: 'TP.HCM' },
  { match: 'sai gon', label: 'TP.HCM (Sài Gòn)' },
  { match: 'ha noi', label: 'Hà Nội' },
  { match: 'hai phong', label: 'Hải Phòng' },
  { match: 'da nang', label: 'Đà Nẵng' },
  { match: 'can tho', label: 'Cần Thơ' },
  { match: 'thua thien hue', label: 'Thừa Thiên Huế' },
  { match: 'hue', label: 'Huế' },
  { match: 'ba ria vung tau', label: 'Bà Rịa - Vũng Tàu' },
  { match: 'vung tau', label: 'Vũng Tàu' },
  { match: 'nha trang', label: 'Nha Trang (Khánh Hòa)' },
  { match: 'da lat', label: 'Đà Lạt (Lâm Đồng)' },
  { match: 'phu tho', label: 'Phú Thọ' },
  { match: 'viet tri', label: 'Việt Trì (Phú Thọ)' },
  { match: 'an giang', label: 'An Giang' },
  { match: 'bac giang', label: 'Bắc Giang' },
  { match: 'bac kan', label: 'Bắc Kạn' },
  { match: 'bac lieu', label: 'Bạc Liêu' },
  { match: 'bac ninh', label: 'Bắc Ninh' },
  { match: 'ben tre', label: 'Bến Tre' },
  { match: 'binh dinh', label: 'Bình Định' },
  { match: 'binh duong', label: 'Bình Dương' },
  { match: 'binh phuoc', label: 'Bình Phước' },
  { match: 'binh thuan', label: 'Bình Thuận' },
  { match: 'ca mau', label: 'Cà Mau' },
  { match: 'cao bang', label: 'Cao Bằng' },
  { match: 'dak lak', label: 'Đắk Lắk' },
  { match: 'dak nong', label: 'Đắk Nông' },
  { match: 'dien bien', label: 'Điện Biên' },
  { match: 'dong nai', label: 'Đồng Nai' },
  { match: 'bien hoa', label: 'Biên Hòa (Đồng Nai)' },
  { match: 'dong thap', label: 'Đồng Tháp' },
  { match: 'gia lai', label: 'Gia Lai' },
  { match: 'ha giang', label: 'Hà Giang' },
  { match: 'ha nam', label: 'Hà Nam' },
  { match: 'ha tinh', label: 'Hà Tĩnh' },
  { match: 'hai duong', label: 'Hải Dương' },
  { match: 'hau giang', label: 'Hậu Giang' },
  { match: 'hoa binh', label: 'Hòa Bình' },
  { match: 'hung yen', label: 'Hưng Yên' },
  { match: 'khanh hoa', label: 'Khánh Hòa' },
  { match: 'kien giang', label: 'Kiên Giang' },
  { match: 'phu quoc', label: 'Phú Quốc (Kiên Giang)' },
  { match: 'kon tum', label: 'Kon Tum' },
  { match: 'lai chau', label: 'Lai Châu' },
  { match: 'lam dong', label: 'Lâm Đồng' },
  { match: 'lang son', label: 'Lạng Sơn' },
  { match: 'lao cai', label: 'Lào Cai' },
  { match: 'long an', label: 'Long An' },
  { match: 'nam dinh', label: 'Nam Định' },
  { match: 'nghe an', label: 'Nghệ An' },
  { match: 'vinh', label: 'TP. Vinh (Nghệ An)' },
  { match: 'ninh binh', label: 'Ninh Bình' },
  { match: 'ninh thuan', label: 'Ninh Thuận' },
  { match: 'phu yen', label: 'Phú Yên' },
  { match: 'quang binh', label: 'Quảng Bình' },
  { match: 'quang nam', label: 'Quảng Nam' },
  { match: 'hoi an', label: 'Hội An (Quảng Nam)' },
  { match: 'quang ngai', label: 'Quảng Ngãi' },
  { match: 'quang ninh', label: 'Quảng Ninh' },
  { match: 'ha long', label: 'Hạ Long (Quảng Ninh)' },
  { match: 'quang tri', label: 'Quảng Trị' },
  { match: 'soc trang', label: 'Sóc Trăng' },
  { match: 'son la', label: 'Sơn La' },
  { match: 'tay ninh', label: 'Tây Ninh' },
  { match: 'thai binh', label: 'Thái Bình' },
  { match: 'thai nguyen', label: 'Thái Nguyên' },
  { match: 'thanh hoa', label: 'Thanh Hóa' },
  { match: 'tien giang', label: 'Tiền Giang' },
  { match: 'tra vinh', label: 'Trà Vinh' },
  { match: 'tuyen quang', label: 'Tuyên Quang' },
  { match: 'vinh long', label: 'Vĩnh Long' },
  { match: 'vinh phuc', label: 'Vĩnh Phúc' },
  { match: 'yen bai', label: 'Yên Bái' },
];

function normalizeAscii(str: string): string {
  return str
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findLocationInText(text: string): string | undefined {
  const ascii = normalizeAscii(text);
  const contextTrigger = /\b(o|tai|song o|song tai|den tu|que o|que tai|que quan|que|tu|khu vuc|tinh|tp|thanh pho|lives in|from)\b/;
  if (!contextTrigger.test(ascii)) {
    return undefined;
  }

  for (const loc of LOCATION_CANONICAL) {
    const pattern = new RegExp(
      `(?:^|\\b)(?:o|tai|song o|song tai|den tu|que o|que tai|que quan|que|tu|khu vuc|tinh|tp|thanh pho|lives in|from)?\\s*(?:tp\\.?\\s*)?${escapeRegex(loc.match)}(?:\\b|$)`,
      'i',
    );
    const hit = pattern.exec(ascii);
    if (hit) {
      // Make sure "tu ..." isn't just "tu 10h" or similar: verify keyword actually preceded or followed near the match
      const start = Math.max(0, hit.index - 22);
      const snippet = ascii.slice(start, hit.index + hit[0].length);
      if (
        /\b(o|tai|song o|song tai|den tu|que o|que tai|que quan|que|tu|tinh|tp|thanh pho|lives in|from)\b/.test(
          snippet,
        )
      ) {
        return loc.label;
      }
    }
  }
  return undefined;
}

export function extractProfileFromText(text: string): ParentProfile {
  const clean = (text || '').trim();
  if (!clean) return {};
  const profile: ParentProfile = {};
  const currentYear = new Date().getFullYear();

  // 1. Phone (Vietnamese mobile / +84)
  const phoneMatch = clean.match(/(?:\+84|0)(?:3|5|7|8|9)\d(?:[\s.-]?\d){7}/);
  if (phoneMatch) {
    profile.phone = phoneMatch[0].replace(/[\s.-]+/g, '');
  }

  // 2. Email
  const emailMatch = clean.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (emailMatch) {
    profile.email = emailMatch[0];
  }

  // 3. Parent age / birth year (avoid confusing child's birth year if preceded by con/bé/cháu)
  const birthYearMatch = clean.match(
    /(?<!con\s)(?<!bé\s)(?<!cháu\s)(?:\bmình|\bem|\banh|\bchị|\btôi)?\s*(?:sinh năm|sn)\s*(19[5-9]\d|200[0-5])\b/i,
  );
  if (birthYearMatch) {
    const year = Number.parseInt(birthYearMatch[1], 10);
    const calcAge = currentYear - year;
    profile.age = calcAge >= 18 && calcAge <= 80 ? `Sinh năm ${year} (${calcAge} tuổi)` : `Sinh năm ${year}`;
  } else {
    const parentAgeMatch = clean.match(/(?:\bmình|\bem|\banh|\bchị|\btôi)\s*(?:năm nay)?\s*(\d{2})\s*tuổi\b/i);
    if (parentAgeMatch) {
      const age = Number.parseInt(parentAgeMatch[1], 10);
      if (age >= 20 && age <= 75) {
        profile.age = `${age} tuổi`;
      }
    }
  }

  // 4. Child age
  const childAgeMatch = clean.match(
    /(?:\bcon(?:\s+mình|\s+em|\s+tôi|\s+nhà\s+mình)?|\bbé|\bcháu|\bmy\s+(?:son|daughter|kid|child))\s*(?:năm\s+nay)?\s*(?:is\s+)?(\d{1,2})\s*(?:tuổi|t\b|years?\s+old|yo\b)/i,
  );
  if (childAgeMatch) {
    const cAge = Number.parseInt(childAgeMatch[1], 10);
    if (cAge >= 4 && cAge <= 19) {
      profile.childAge = `${cAge} tuổi`;
    }
  }

  // 5. Hometown / City
  const hometown = findLocationInText(clean);
  if (hometown) {
    profile.hometown = hometown;
  }

  // 6. Self-introduced parent name (Unicode-safe uppercase words for Vietnamese diacritics)
  const nameMatch = clean.match(
    /(?:^|[\s,.;:!?])(?:mình|em|anh|chị|tôi)\s+(?:tên(?:\s+là)?|là)\s+(\p{Lu}\p{Ll}+(?:\s+\p{Lu}\p{Ll}+){0,2})(?=$|[\s,.;:!?])/u,
  );
  if (nameMatch) {
    const candidate = nameMatch[1].trim();
    if (!/^(Phụ|Huynh|Mẹ|Bố|Ba|Anh|Chị|Em)$/i.test(candidate)) {
      profile.parentName = candidate;
    }
  }

  return profile;
}

export function sanitizeParentProfile(raw: unknown): ParentProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const pick = (k: keyof ParentProfile, maxLen = 180): string | undefined => {
    const v = obj[k];
    if (typeof v !== 'string') return undefined;
    const trimmed = v.trim().slice(0, maxLen);
    return trimmed || undefined;
  };
  const out: ParentProfile = {};
  const fields: Array<[keyof ParentProfile, number]> = [
    ['parentName', 100],
    ['age', 80],
    ['hometown', 120],
    ['childAge', 60],
    ['phone', 40],
    ['email', 120],
    ['profileUrl', 350],
    ['notes', 240],
  ];
  for (const [k, maxLen] of fields) {
    const val = pick(k, maxLen);
    if (val) out[k] = val;
  }
  return Object.keys(out).length > 0 ? out : null;
}
