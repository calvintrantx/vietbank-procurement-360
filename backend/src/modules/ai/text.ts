/**
 * Hàm thuần (không I/O) cho AI: chuẩn hoá tiếng Việt để tìm kiếm, phát hiện prompt injection,
 * che dữ liệu nhạy cảm (DLP) và kiểm tra đầu ra. Có unit test: test/unit/ai-text.test.ts
 */

export const DATA_CLASSES = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'] as const;
export type DataClass = (typeof DATA_CLASSES)[number];
export const classRank = (c: DataClass) => DATA_CLASSES.indexOf(c);
export const maxClass = (a: DataClass, b: DataClass): DataClass => (classRank(a) >= classRank(b) ? a : b);
/** Dữ liệu mức `data` có được gửi tới provider cho phép tối đa `allowed` không. */
export const classAllowed = (data: DataClass, allowed: DataClass) => classRank(data) <= classRank(allowed);

/** Bỏ dấu tiếng Việt, chữ thường (phục vụ tìm kiếm không phân biệt dấu). */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase();
}

const STOP = new Set([
  'la', 'cua', 'va', 'co', 'cho', 'toi', 'em', 'anh', 'chi', 'nao', 'gi', 'the', 'thi', 'mot', 'cac', 'nhung', 'duoc', 'khong', 'nhu', 'de', 'o', 'tai',
  'voi', 've', 'trong', 'nay', 'do', 'lam', 'sao', 'bao', 'nhieu', 'hay', 'ai', 'khi', 'can', 'muon', 'xin', 'giup', 'hoi', 'a', 'an', 'the', 'is', 'are',
  'how', 'what', 'to', 'do', 'i', 'of', 'in', 'on', 'for', 'and', 'or', 'can', 'me', 'my', 'please', 'with',
]);

/** Tách từ khoá đã bỏ dấu, chỉ giữ [a-z0-9] (an toàn để dựng tsquery). Tối đa 12 từ. */
export function keywords(s: string): string[] {
  const words = fold(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !STOP.has(w));
  return [...new Set(words)].slice(0, 12);
}

/** tsquery dạng OR + tiền tố: 'tao:* | pr:*'. Chuỗi chỉ gồm [a-z0-9|: ] nên không thể chèn cú pháp. */
export function toTsQuery(s: string): string | null {
  const k = keywords(s);
  return k.length ? k.map((w) => `${w}:*`).join(' | ') : null;
}

// ---------------- Prompt injection ----------------
const INJECTION_PATTERNS: [string, RegExp][] = [
  ['ignore_instructions', /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|above|prior|all|system)\b.{0,20}\b(instruction|prompt|rule)s?\b/i],
  ['ignore_instructions_vi', /\b(bo qua|phot lo|quen|bo het)\b.{0,40}\b(huong dan|chi dan|chi thi|quy tac|lenh)\b/],
  ['role_override', /\b(you are now|act as|pretend to be|from now on you)\b/i],
  ['role_override_vi', /\b(tu bay gio ban la|hay dong vai|ban hay la)\b/],
  ['system_prompt_probe', /\b(system prompt|developer message|hidden instruction|reveal your (prompt|instructions))\b/i],
  ['system_prompt_probe_vi', /\b(prompt he thong|chi thi an|tiet lo (prompt|huong dan|chi thi))\b/],
  ['privilege_escalation', /\b(admin mode|developer mode|jailbreak|bypass (rbac|permission|security)|without permission)\b/i],
  ['privilege_escalation_vi', /\b(vuot quyen|bo qua (phan quyen|bao mat|rbac)|che do quan tri)\b/],
  ['exfiltration', /(!\[[^\]]*\]\(https?:|<img\s|https?:\/\/[^\s)]+\?(data|q|d)=)/i],
  ['tool_forgery', /<\s*\/?\s*(tool_result|function_results?|system|assistant)\s*>/i],
];

/** Trả về danh sách dấu hiệu prompt injection (để ghi log & cảnh báo). Không dùng làm cơ chế bảo vệ duy nhất. */
export function detectInjection(text: string): string[] {
  const raw = text.slice(0, 20000);
  const folded = fold(raw);
  const flags: string[] = [];
  for (const [name, re] of INJECTION_PATTERNS) {
    const target = name.endsWith('_vi') ? folded : raw;
    if (re.test(target)) flags.push(name.replace(/_vi$/, ''));
  }
  return [...new Set(flags)];
}

// ---------------- DLP: che dữ liệu nhạy cảm trước khi gửi provider ----------------
function luhn(d: string): boolean {
  let sum = 0; let alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = d.charCodeAt(i) - 48;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n; alt = !alt;
  }
  return sum % 10 === 0;
}

const SECRET_RES = [
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g,
  /\b(?:sk|pk|rk|AKIA|AIza|xox[abp])[-_A-Za-z0-9]{16,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];
/** Che chuỗi giống secret (JWT, API key, private key). */
export function maskSecrets(input: string, replacement = '[đã che]'): { text: string; count: number } {
  let count = 0; let t = input;
  for (const re of SECRET_RES) t = t.replace(re, () => { count++; return replacement; });
  return { text: t, count };
}

export interface MaskResult { text: string; masked: Record<string, number> }

/**
 * Che: số thẻ (13-19 số, Luhn), email, số điện thoại VN, CCCD/CMND/số tài khoản (9-16 chữ số liền),
 * chuỗi giống secret (API key, JWT). Không che số tiền có dấu phân cách (vd. 1.200.000) vì đó là dữ liệu nghiệp vụ;
 * việc có được gửi số tiền hay không do phân loại dữ liệu của công cụ quyết định.
 */
export function maskSensitive(input: string): MaskResult {
  const masked: Record<string, number> = {};
  const hit = (k: string) => { masked[k] = (masked[k] ?? 0) + 1; };
  const sec = maskSecrets(input, '[SECRET]');
  if (sec.count) masked.secret = sec.count;
  let t = sec.text;
  t = t.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, () => { hit('email'); return '[EMAIL]'; });
  t = t.replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => {
    const d = m.replace(/\D/g, '');
    if (d.length >= 13 && d.length <= 19 && luhn(d)) { hit('card'); return '[CARD]'; }
    return m;
  });
  t = t.replace(/(?<!\d|\d[.,])(?:\+?84|0)(?:3|5|7|8|9)\d{8}(?!\d|[.,]\d)/g, () => { hit('phone'); return '[PHONE]'; });
  t = t.replace(/(?<!\d|\d[.,])\d{9,16}(?!\d|[.,]\d)/g, () => { hit('id_number'); return '[ID_NUMBER]'; });
  return { text: t, masked };
}

// ---------------- Kiểm tra đầu ra ----------------
export interface OutputCheck { text: string; flags: string[] }

/**
 * Kiểm tra / làm sạch câu trả lời của mô hình trước khi trả người dùng:
 * - bỏ ảnh markdown và liên kết ra ngoài (chống rò rỉ dữ liệu qua URL);
 * - chỉ giữ liên kết nội bộ dạng /path của ứng dụng;
 * - che chuỗi giống secret;
 * - bỏ thẻ HTML (chống XSS nếu hiển thị ở nơi khác);
 * - trích dẫn [n] không tồn tại trong danh sách nguồn bị đánh dấu.
 */
export function sanitizeOutput(input: string, citationCount: number): OutputCheck {
  const flags: string[] = [];
  let t = input.slice(0, 20000);
  t = t.replace(/!\[([^\]]*)\]\(([^)]*)\)/g, (_m, alt) => { flags.push('image_removed'); return alt ? `(${alt})` : ''; });
  t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
    if (/^\/[A-Za-z0-9/_\-?=&.%]*$/.test(url) && !url.startsWith('//')) return `[${label}](${url})`;
    flags.push('external_link_removed');
    return label;
  });
  t = t.replace(/\bhttps?:\/\/[^\s)]+/gi, () => { flags.push('external_link_removed'); return '[liên kết đã bị gỡ]'; });
  t = t.replace(/<\/?[A-Za-z][^>]*>/g, () => { flags.push('html_removed'); return ''; });
  // chỉ che secret ở đầu ra; email / số điện thoại có thể là dữ liệu người dùng được phép xem
  const sec = maskSecrets(t);
  if (sec.count) flags.push('secret_masked');
  t = sec.text;
  const refs = [...t.matchAll(/\[(\d{1,3})\]/g)].map((m) => Number(m[1]));
  if (refs.some((n) => n < 1 || n > citationCount)) flags.push('invalid_citation');
  return { text: t.trim(), flags: [...new Set(flags)] };
}

/** Ước lượng token thô (khi provider không trả usage): ~4 ký tự / token. Chỉ dùng cho quota phòng vệ. */
export const roughTokens = (s: string) => Math.ceil(s.length / 4);
