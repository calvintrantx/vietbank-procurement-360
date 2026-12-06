/**
 * Mẫu văn bản (DOCUMENT_TEMPLATE) và chính sách tài chính (FINANCE_POLICY), Phase MN-4b (REQ-MN-019, 026, 028).
 * Hàm thuần: kiểm tra cấu hình, thay placeholder theo danh sách trắng. Không eval, không regex do người dùng nhập.
 */

export const TEMPLATE_SCOPES = ['RFX_INVITATION', 'TTMS'] as const;
export type TemplateScope = (typeof TEMPLATE_SCOPES)[number];

/**
 * Placeholder được phép theo phạm vi. Thư mời RFx gửi ra ngoài nên KHÔNG có ngân sách nội bộ, giá benchmark,
 * hay thông tin NCC khác (REQ-MN-016, 018).
 */
export const TEMPLATE_PLACEHOLDERS: Record<TemplateScope, string[]> = {
  RFX_INVITATION: ['rfx.code', 'rfx.kind', 'rfx.title', 'rfx.description', 'rfx.due_date', 'rfx.clarification_deadline', 'rfx.currency',
    'vendor.code', 'vendor.name', 'vendor.contact_name', 'issuer.name', 'today'],
  TTMS: ['ttms.code', 'ttms.title', 'ttms.description', 'ttms.status', 'ttms.total_vnd', 'ttms.prepared_by', 'ttms.doc_version', 'issuer.name', 'today'],
};

const PH = /\{\{\s*([a-z_]+(?:\.[a-z_]+)?)\s*\}\}/g;

export interface TemplatePayload {
  scope: TemplateScope;
  title: string;
  sections: { heading?: string; body: string }[];
  include_items_table?: boolean;
  footer?: string;
}

export const FINANCE_POLICIES = ['COST_AVOIDANCE'] as const;
export const COST_AVOIDANCE_BASES = ['AVERAGE_INITIAL', 'SECOND_LOWEST_INITIAL', 'SECOND_HIGHEST_INITIAL', 'BENCHMARK'] as const;
export type CostAvoidanceBasis = (typeof COST_AVOIDANCE_BASES)[number];
export interface FinancePolicyPayload {
  policy: 'COST_AVOIDANCE';
  cost_avoidance_basis: CostAvoidanceBasis;
  /** Khi chọn BENCHMARK mà RFx chưa nhập giá benchmark: dùng bình quân hay không tính. */
  benchmark_fallback?: 'AVERAGE_INITIAL' | 'NONE';
  /** Khối Tài chính đã xác nhận cách tính hay chưa (hiển thị trong từ điển chỉ số). */
  finance_confirmed?: boolean;
  note?: string;
}
/** Mặc định khi chưa có chính sách được publish: bình quân báo giá ban đầu, chưa được Khối Tài chính xác nhận. */
export const DEFAULT_COST_AVOIDANCE: FinancePolicyPayload = { policy: 'COST_AVOIDANCE', cost_avoidance_basis: 'AVERAGE_INITIAL', benchmark_fallback: 'AVERAGE_INITIAL', finance_confirmed: false };

interface Issue { level: 'error' | 'warning'; path: string; message: string }
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const result = (issues: Issue[]) => ({ valid: !issues.some((i) => i.level === 'error'), issues });

export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(PH)].map((m) => m[1]);
}

export function validateDocumentTemplate(p: unknown) {
  const issues: Issue[] = [];
  if (!isObj(p)) return result([{ level: 'error', path: '', message: 'Cấu hình phải là object' }]);
  if (!TEMPLATE_SCOPES.includes(p.scope)) return result([{ level: 'error', path: 'scope', message: `Phạm vi phải là một trong ${TEMPLATE_SCOPES.join(', ')}` }]);
  const allowed = TEMPLATE_PLACEHOLDERS[p.scope as TemplateScope];
  const checkText = (path: string, v: unknown, max: number, required: boolean) => {
    if (v === undefined || v === null || v === '') { if (required) issues.push({ level: 'error', path, message: 'Bắt buộc' }); return; }
    if (typeof v !== 'string') { issues.push({ level: 'error', path, message: 'Phải là chuỗi' }); return; }
    if (v.length > max) issues.push({ level: 'error', path, message: `Tối đa ${max} ký tự` });
    for (const ph of placeholdersIn(v)) if (!allowed.includes(ph)) issues.push({ level: 'error', path, message: `Placeholder {{${ph}}} không được phép cho ${p.scope}` });
    // Dấu {{ không khớp mẫu placeholder: báo lỗi để không lọt chuỗi thô ra văn bản.
    const stray = v.replace(PH, '');
    if (stray.includes('{{') || stray.includes('}}')) issues.push({ level: 'error', path, message: 'Có dấu {{ }} không đúng cú pháp placeholder' });
  };
  checkText('title', p.title, 300, true);
  if (!Array.isArray(p.sections) || !p.sections.length) issues.push({ level: 'error', path: 'sections', message: 'Cần ít nhất một đoạn' });
  else {
    if (p.sections.length > 30) issues.push({ level: 'error', path: 'sections', message: 'Tối đa 30 đoạn' });
    p.sections.forEach((s: unknown, i: number) => {
      if (!isObj(s)) { issues.push({ level: 'error', path: `sections[${i}]`, message: 'Đoạn phải là object' }); return; }
      checkText(`sections[${i}].heading`, s.heading, 200, false);
      checkText(`sections[${i}].body`, s.body, 5000, true);
    });
  }
  checkText('footer', p.footer, 1000, false);
  if (p.include_items_table !== undefined && typeof p.include_items_table !== 'boolean') issues.push({ level: 'error', path: 'include_items_table', message: 'Phải là true / false' });
  return result(issues);
}

export function validateFinancePolicy(p: unknown) {
  const issues: Issue[] = [];
  if (!isObj(p)) return result([{ level: 'error', path: '', message: 'Cấu hình phải là object' }]);
  if (!FINANCE_POLICIES.includes(p.policy)) issues.push({ level: 'error', path: 'policy', message: `Chính sách phải là một trong ${FINANCE_POLICIES.join(', ')}` });
  if (!COST_AVOIDANCE_BASES.includes(p.cost_avoidance_basis)) issues.push({ level: 'error', path: 'cost_avoidance_basis', message: `Cách tính phải là một trong ${COST_AVOIDANCE_BASES.join(', ')}` });
  if (p.benchmark_fallback !== undefined && !['AVERAGE_INITIAL', 'NONE'].includes(p.benchmark_fallback)) issues.push({ level: 'error', path: 'benchmark_fallback', message: 'Chỉ nhận AVERAGE_INITIAL hoặc NONE' });
  if (p.finance_confirmed !== undefined && typeof p.finance_confirmed !== 'boolean') issues.push({ level: 'error', path: 'finance_confirmed', message: 'Phải là true / false' });
  if (p.note !== undefined && (typeof p.note !== 'string' || p.note.length > 1000)) issues.push({ level: 'error', path: 'note', message: 'Ghi chú tối đa 1000 ký tự' });
  if (p.finance_confirmed !== true) issues.push({ level: 'warning', path: 'finance_confirmed', message: 'Chưa có xác nhận của Khối Tài chính: số liệu chi phí tránh được sẽ ghi chú "chờ xác nhận"' });
  return result(issues);
}

/** Thay placeholder bằng giá trị trong `values`; placeholder thiếu giá trị thành chuỗi rỗng. */
export function fillTemplate(text: string, values: Record<string, string | null | undefined>): string {
  return text.replace(PH, (_m, key: string) => values[key] ?? '');
}

/** Chạy thử mẫu với dữ liệu mẫu (Studio "Chạy thử"). */
export function previewTemplate(p: TemplatePayload, sample: Record<string, string>) {
  return {
    title: fillTemplate(p.title, sample),
    sections: p.sections.map((s) => ({ heading: s.heading ? fillTemplate(s.heading, sample) : null, body: fillTemplate(s.body, sample) })),
    footer: p.footer ? fillTemplate(p.footer, sample) : null,
    include_items_table: p.include_items_table ?? false,
  };
}
