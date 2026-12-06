/**
 * Đánh giá báo giá và Savings / Cost Avoidance (Phase MN-4a, REQ-MN-021, 026). Hàm thuần, không truy cập DB.
 * Tiền tính bằng BigInt theo đơn vị xu (2 chữ số thập phân); điểm (0–100) làm tròn 2 chữ số.
 */

const toCents = (s: string | number): bigint => {
  const str = String(s).trim();
  const neg = str.startsWith('-');
  const [i, f = ''] = (neg ? str.slice(1) : str).split('.');
  const v = BigInt(i || '0') * 100n + BigInt((f + '00').slice(0, 2));
  return neg ? -v : v;
};
const fromCents = (c: bigint): string => {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
};
/** Chia làm tròn half-up cho số không âm. */
const divRound = (a: bigint, b: bigint): bigint => (a * 2n + b) / (2n * b);
const scoreStr = (x100: bigint) => fromCents(x100);

export interface QuoteForEval {
  vendor_id: string;
  total_amount: string;      // tổng sau VAT
  other_costs: string;       // chi phí khác trong vòng đời (TCO)
  technical_score: string | null;
}

export interface EvaluatedQuote {
  vendor_id: string;
  tco: string;
  commercial_score: string;
  technical_score: string | null;
  weighted_score: string | null;
  rank: number;
}

/**
 * - TCO = tổng báo giá sau VAT + chi phí khác.
 * - Điểm thương mại = TCO thấp nhất / TCO × 100.
 * - LOWEST_PRICE: xếp hạng theo TCO tăng dần.
 * - WEIGHTED: điểm tổng = (trọng số kỹ thuật × điểm kỹ thuật + trọng số thương mại × điểm thương mại) / 100;
 *   thiếu điểm kỹ thuật của NCC nào thì `complete = false` và NCC đó chưa có điểm tổng.
 * Hoà điểm: TCO thấp hơn đứng trước, sau đó theo vendor_id để ổn định.
 */
export function evaluateQuotes(quotes: QuoteForEval[], method: 'LOWEST_PRICE' | 'WEIGHTED', technicalWeight: string, commercialWeight: string) {
  if (!quotes.length) return { complete: true, recommended_vendor_id: null as string | null, rows: [] as EvaluatedQuote[] };
  const tw = toCents(technicalWeight);
  const cw = toCents(commercialWeight);
  const tco = quotes.map((q) => toCents(q.total_amount) + toCents(q.other_costs));
  const min = tco.reduce((a, b) => (b < a ? b : a));
  const rows = quotes.map((q, i) => {
    const comm = tco[i] === 0n ? 10000n : divRound(min * 10000n, tco[i]);
    const tech = q.technical_score === null ? null : toCents(q.technical_score);
    const weighted = method === 'WEIGHTED'
      ? (tech === null ? null : divRound(tw * tech + cw * comm, 10000n))
      : null;
    return { q, tco: tco[i], comm, tech, weighted };
  });
  const complete = method === 'LOWEST_PRICE' || rows.every((r) => r.tech !== null);
  const sorted = [...rows].sort((a, b) => {
    if (method === 'WEIGHTED') {
      const wa = a.weighted ?? -1n; const wb = b.weighted ?? -1n;
      if (wa !== wb) return wb > wa ? 1 : -1;
    }
    if (a.tco !== b.tco) return a.tco < b.tco ? -1 : 1;
    return a.q.vendor_id < b.q.vendor_id ? -1 : 1;
  });
  const out: EvaluatedQuote[] = sorted.map((r, i) => ({
    vendor_id: r.q.vendor_id,
    tco: fromCents(r.tco),
    commercial_score: scoreStr(r.comm),
    technical_score: r.tech === null ? null : scoreStr(r.tech),
    weighted_score: r.weighted === null ? null : scoreStr(r.weighted),
    rank: i + 1,
  }));
  return { complete, recommended_vendor_id: complete ? out[0].vendor_id : null, rows: out };
}

export type CostAvoidanceBasis = 'AVERAGE_INITIAL' | 'SECOND_LOWEST_INITIAL' | 'SECOND_HIGHEST_INITIAL' | 'BENCHMARK';

export interface SavingsInput {
  awarded_initial_total: string;          // phiên bản đầu tiên của NCC trúng
  awarded_final_total: string;            // phiên bản hiện hành của NCC trúng (giá chốt)
  initial_totals: string[];               // phiên bản đầu tiên của mọi NCC đã báo giá (gồm NCC trúng)
  budget_vnd: string | null;              // ngân sách PR (VND), chỉ để tính chênh lệch ngân sách, KHÔNG phải tiết giảm
  currency: string;
  /** Cách tính mốc cho chi phí tránh được (chính sách FINANCE_POLICY / COST_AVOIDANCE). Mặc định bình quân. */
  basis?: CostAvoidanceBasis;
  benchmark?: string | null;              // giá benchmark của RFx (cùng tiền tệ)
  benchmark_fallback?: 'AVERAGE_INITIAL' | 'NONE';
  finance_confirmed?: boolean;
}

/**
 * Savings chuẩn hoá theo Financial Calculation Dictionary:
 * - negotiated_savings = báo giá ban đầu của NCC trúng − giá chốt (≥ 0). Cùng phạm vi vì hạng mục / số lượng RFx cố định.
 * - cost_avoidance     = mốc − giá chốt (≥ 0), mốc theo chính sách: bình quân báo giá ban đầu (mặc định), báo giá ban đầu thấp thứ hai,
 *                        cao thứ hai, hoặc giá benchmark. Không đủ dữ liệu cho mốc thì không tính (0, basis_used = NONE). Báo cáo tách riêng.
 * - budget_variance    = ngân sách PR − giá chốt (chỉ khi cùng VND). Không phải tiết giảm: ngân sách chưa dùng không được coi là savings.
 */
export function computeSavings(i: SavingsInput) {
  const initial = toCents(i.awarded_initial_total);
  const final = toCents(i.awarded_final_total);
  const totals = i.initial_totals.map(toCents);
  const n = BigInt(totals.length || 1);
  const avg = totals.reduce((a, b) => a + b, 0n) / n;
  const asc = [...totals].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const basis: CostAvoidanceBasis = i.basis ?? 'AVERAGE_INITIAL';
  let used: CostAvoidanceBasis | 'NONE' = basis;
  let baseline: bigint | null;
  switch (basis) {
    case 'AVERAGE_INITIAL': baseline = totals.length ? avg : null; break;
    case 'SECOND_LOWEST_INITIAL': baseline = asc.length >= 2 ? asc[1] : null; break;
    case 'SECOND_HIGHEST_INITIAL': baseline = asc.length >= 2 ? asc[asc.length - 2] : null; break;
    case 'BENCHMARK':
      if (i.benchmark) baseline = toCents(i.benchmark);
      else if ((i.benchmark_fallback ?? 'AVERAGE_INITIAL') === 'AVERAGE_INITIAL' && totals.length) { baseline = avg; used = 'AVERAGE_INITIAL'; }
      else baseline = null;
      break;
  }
  if (baseline === null) used = 'NONE';
  const neg = initial - final;
  const avoid = baseline === null ? 0n : baseline - final;
  const pct = (part: bigint, base: bigint | null) => (base !== null && base > 0n && part > 0n ? scoreStr(divRound(part * 10000n, base)) : '0.00');
  return {
    currency: i.currency,
    initial_quote: fromCents(initial),
    final_price: fromCents(final),
    average_initial_quote: fromCents(avg),
    negotiated_savings: fromCents(neg > 0n ? neg : 0n),
    negotiated_savings_pct: pct(neg, initial),
    cost_avoidance: fromCents(avoid > 0n ? avoid : 0n),
    cost_avoidance_pct: pct(avoid, baseline),
    cost_avoidance_basis: basis,
    cost_avoidance_basis_used: used,
    cost_avoidance_baseline: baseline === null ? null : fromCents(baseline),
    cost_avoidance_finance_confirmed: i.finance_confirmed ?? false,
    budget_variance: i.budget_vnd !== null && i.currency === 'VND' ? fromCents(toCents(i.budget_vnd) - final) : null,
  };
}

/** Financial Calculation Dictionary (REQ-MN-051): định nghĩa, công thức, nguồn dữ liệu, đơn vị. */
export const FINANCIAL_DICTIONARY = [
  { key: 'tco', name_vi: 'Tổng chi phí sở hữu (TCO)', name_en: 'Total cost of ownership', formula: 'total_amount (sau VAT) + other_costs', source: 'rfq_quotes phiên bản hiện hành', unit: 'tiền tệ RFx' },
  { key: 'commercial_score', name_vi: 'Điểm thương mại', name_en: 'Commercial score', formula: 'min(TCO) / TCO × 100', source: 'rfq_quotes', unit: 'điểm 0–100' },
  { key: 'weighted_score', name_vi: 'Điểm tổng có trọng số', name_en: 'Weighted score', formula: '(trọng số KT × điểm KT + trọng số TM × điểm TM) / 100', source: 'rfq_evaluations, rfqs.technical_weight / commercial_weight', unit: 'điểm 0–100' },
  { key: 'initial_quote', name_vi: 'Báo giá ban đầu', name_en: 'Initial quote', formula: 'total_amount của phiên bản 1 (INITIAL)', source: 'rfq_quotes revision = 1', unit: 'tiền tệ RFx' },
  { key: 'final_price', name_vi: 'Giá chốt', name_en: 'Final price', formula: 'total_amount phiên bản hiện hành của NCC trúng', source: 'rfq_quotes is_current', unit: 'tiền tệ RFx' },
  { key: 'negotiated_savings', name_vi: 'Tiết giảm do đàm phán', name_en: 'Negotiated savings', formula: 'max(0, báo giá ban đầu NCC trúng − giá chốt)', source: 'rfq_quotes', unit: 'tiền tệ RFx', note: 'Cùng phạm vi (hạng mục, số lượng RFx cố định); giảm phạm vi không được tính.' },
  { key: 'cost_avoidance', name_vi: 'Chi phí tránh được (cạnh tranh)', name_en: 'Cost avoidance', formula: 'max(0, mốc − giá chốt); mốc theo chính sách FINANCE_POLICY / COST_AVOIDANCE: bình quân báo giá ban đầu các NCC (mặc định) | báo giá ban đầu thấp thứ hai | cao thứ hai | giá benchmark của RFx', source: 'rfq_quotes revision = 1, rfqs.benchmark_amount, config FINANCE_POLICY', unit: 'tiền tệ RFx', note: 'Báo cáo tách riêng, không cộng vào Negotiated savings. Cách tính cần Khối Tài chính xác nhận (cờ finance_confirmed của chính sách).' },
  { key: 'benchmark', name_vi: 'Giá benchmark', name_en: 'Benchmark price', formula: 'Giá tham chiếu người lập RFx nhập kèm nguồn; tham khảo thêm đơn giá trúng gần nhất cùng SKU / mô tả', source: 'rfqs.benchmark_amount, rfq_quote_lines của RFx đã chọn NCC', unit: 'tiền tệ RFx', note: 'Không gửi cho NCC.' },
  { key: 'budget_variance', name_vi: 'Chênh lệch so với ngân sách', name_en: 'Budget variance', formula: 'ngân sách PR (VND) − giá chốt', source: 'purchase_requests.budget_amount_vnd', unit: 'VND', note: 'KHÔNG phải tiết giảm: ngân sách chưa dùng không được coi là savings.' },
] as const;
