/**
 * Cấu hình Scorecard NCC (VENDOR_SCORECARD), Phase MN-6b (REQ-MN-045): tiêu chí, trọng số, loại kỳ đánh giá, vai trò được chấm.
 * Hàm thuần để unit test. Điểm tính bằng số nguyên (không float): tổng x100 = Σ điểm x trọng số x 20.
 */
import { ROLES } from '../../core/rbac/catalog.js';

export const SCORECARD_PERIOD_TYPES = ['Q', 'H', 'FY'] as const;
export type ScorecardPeriodType = (typeof SCORECARD_PERIOD_TYPES)[number];

export interface ScorecardCriterion { code: string; name_vi: string; name_en?: string; weight: number; description?: string }
export interface VendorScorecardPayload {
  criteria: ScorecardCriterion[];
  /** Loại kỳ được phép: quý (2026-Q1), nửa năm (2026-H1), năm (2026-FY). Mặc định cả ba. */
  period_types?: ScorecardPeriodType[];
  /** Vai trò được chấm điểm (ngoài quyền vendor.manage). Bỏ trống = mọi người có vendor.manage. */
  evaluator_roles?: string[];
  note?: string;
}

/** Bộ tiêu chí mặc định khi chưa publish cấu hình (giữ đúng trọng số cũ 30/25/20/15/10). */
export const DEFAULT_VENDOR_SCORECARD: VendorScorecardPayload = {
  criteria: [
    { code: 'quality', name_vi: 'Chất lượng', name_en: 'Quality', weight: 30 },
    { code: 'delivery', name_vi: 'Giao hàng', name_en: 'Delivery', weight: 25 },
    { code: 'price', name_vi: 'Giá', name_en: 'Price', weight: 20 },
    { code: 'service', name_vi: 'Dịch vụ', name_en: 'Service', weight: 15 },
    { code: 'compliance', name_vi: 'Tuân thủ', name_en: 'Compliance', weight: 10 },
  ],
  period_types: ['Q', 'H', 'FY'],
};

interface Issue { level: 'error' | 'warning'; path: string; message: string }
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const CODE = /^[a-z][a-z0-9_]{1,29}$/;

export function validateVendorScorecard(p: unknown) {
  const issues: Issue[] = [];
  const res = () => ({ valid: !issues.some((i) => i.level === 'error'), issues });
  if (!isObj(p)) { issues.push({ level: 'error', path: '', message: 'Cấu hình phải là object' }); return res(); }
  if (!Array.isArray(p.criteria) || p.criteria.length < 2 || p.criteria.length > 15) {
    issues.push({ level: 'error', path: 'criteria', message: 'Cần từ 2 đến 15 tiêu chí' });
  } else {
    const seen = new Set<string>();
    let sum = 0;
    p.criteria.forEach((c: unknown, i: number) => {
      const path = `criteria[${i}]`;
      if (!isObj(c)) { issues.push({ level: 'error', path, message: 'Tiêu chí phải là object' }); return; }
      if (typeof c.code !== 'string' || !CODE.test(c.code)) issues.push({ level: 'error', path: `${path}.code`, message: 'Mã: chữ thường, số, gạch dưới (2-30 ký tự)' });
      else if (seen.has(c.code)) issues.push({ level: 'error', path: `${path}.code`, message: `Mã ${c.code} bị trùng` });
      else seen.add(c.code);
      if (typeof c.name_vi !== 'string' || !c.name_vi.trim() || c.name_vi.length > 200) issues.push({ level: 'error', path: `${path}.name_vi`, message: 'Tên tiếng Việt bắt buộc, tối đa 200 ký tự' });
      if (c.name_en !== undefined && (typeof c.name_en !== 'string' || c.name_en.length > 200)) issues.push({ level: 'error', path: `${path}.name_en`, message: 'Tối đa 200 ký tự' });
      if (c.description !== undefined && (typeof c.description !== 'string' || c.description.length > 1000)) issues.push({ level: 'error', path: `${path}.description`, message: 'Tối đa 1000 ký tự' });
      if (!Number.isInteger(c.weight) || c.weight < 1 || c.weight > 100) issues.push({ level: 'error', path: `${path}.weight`, message: 'Trọng số là số nguyên 1-100' });
      else sum += c.weight;
    });
    if (sum !== 100 && !issues.some((i) => i.path.endsWith('.weight'))) issues.push({ level: 'error', path: 'criteria', message: `Tổng trọng số phải bằng 100 (hiện ${sum})` });
  }
  if (p.period_types !== undefined) {
    if (!Array.isArray(p.period_types) || !p.period_types.length || p.period_types.some((t: unknown) => !SCORECARD_PERIOD_TYPES.includes(t as ScorecardPeriodType))) {
      issues.push({ level: 'error', path: 'period_types', message: `Chỉ nhận ${SCORECARD_PERIOD_TYPES.join(', ')}` });
    }
  }
  if (p.evaluator_roles !== undefined) {
    if (!Array.isArray(p.evaluator_roles) || p.evaluator_roles.some((r: unknown) => typeof r !== 'string' || !/^[A-Z][A-Z0-9_]{1,39}$/.test(r))) {
      issues.push({ level: 'error', path: 'evaluator_roles', message: 'Danh sách mã vai trò (chữ in hoa)' });
    } else {
      const known = new Set(ROLES.map((r) => r.code));
      for (const r of p.evaluator_roles as string[]) if (!known.has(r)) issues.push({ level: 'warning', path: 'evaluator_roles', message: `Vai trò ${r} không có trong danh mục mặc định` });
      if ((p.evaluator_roles as string[]).includes('ADMIN')) issues.push({ level: 'error', path: 'evaluator_roles', message: 'Quản trị hệ thống không được chấm điểm NCC' });
    }
  }
  if (p.note !== undefined && (typeof p.note !== 'string' || p.note.length > 1000)) issues.push({ level: 'error', path: 'note', message: 'Ghi chú tối đa 1000 ký tự' });
  return res();
}

/** Kỳ đánh giá hợp lệ theo loại kỳ được phép. */
export function periodAllowed(period: string, types: readonly ScorecardPeriodType[] = SCORECARD_PERIOD_TYPES): boolean {
  const m = /^[0-9]{4}-(Q[1-4]|H[12]|FY)$/.exec(period);
  if (!m) return false;
  const t: ScorecardPeriodType = m[1]!.startsWith('Q') ? 'Q' : m[1]!.startsWith('H') ? 'H' : 'FY';
  return types.includes(t);
}

/** Tổng điểm thang 100, chuỗi 2 chữ số thập phân, tính bằng số nguyên: Σ (điểm / 5) x trọng số. */
export function weightedTotal(scores: { weight: number; score: number }[]): string {
  const x100 = scores.reduce((a, s) => a + s.score * s.weight * 20, 0); // (score/5)*weight*100
  return `${Math.trunc(x100 / 100)}.${String(x100 % 100).padStart(2, '0')}`;
}
