/**
 * Chuỗi số liệu tài chính end-to-end: Kế hoạch → PR (Parent/Child) → Line Item → TTMS → Hợp đồng/PO → Thanh toán.
 *
 * Nguyên tắc chống tính trùng (double counting):
 *  - Mỗi đồng giá trị TTMS / hợp đồng / thanh toán chỉ thuộc đúng 1 line item → 1 PR → 1 PR gốc.
 *  - PR gốc được phân bổ vào nhiều hạng mục kế hoạch theo tỷ lệ số tiền phân bổ (allocated_amount_vnd).
 *    Phần chia dùng phương pháp "phần dư lớn nhất" để tổng các phần luôn đúng bằng tổng gốc (không lệch 1 đồng).
 *  - Thanh toán ở cấp hợp đồng được chia về các dòng hợp đồng theo tỷ lệ giá trị dòng.
 *  - REFUND được trừ; các loại khác được cộng.
 * Tất cả phép tính dùng BigInt (VND, số nguyên) - không dùng số thực cho tiền.
 */

export type Vnd = bigint;

/** Chia `total` theo trọng số, tổng kết quả luôn bằng `total` (Largest Remainder / Hamilton). */
export function allocate(total: Vnd, weights: Vnd[]): Vnd[] {
  const n = weights.length;
  if (!n) return [];
  const sumW = weights.reduce((a, b) => a + b, 0n);
  if (sumW <= 0n) {
    // không có trọng số: dồn hết vào phần tử đầu (tránh mất số liệu)
    return weights.map((_, i) => (i === 0 ? total : 0n));
  }
  const neg = total < 0n;
  const abs = neg ? -total : total;
  const base = weights.map((w) => (abs * w) / sumW);
  const rema = weights.map((w, i) => ({ i, r: (abs * w) % sumW }));
  let left = abs - base.reduce((a, b) => a + b, 0n);
  rema.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (let k = 0; left > 0n; k = (k + 1) % n, left--) base[rema[k].i] += 1n;
  return neg ? base.map((v) => -v) : base;
}

export interface ChainInput {
  /** PR -> PR cha (null nếu là PR gốc) */
  prParent: Map<string, string | null>;
  /** Liên kết PR gốc ↔ hạng mục kế hoạch */
  links: { prId: string; planId: string; allocated: Vnd }[];
  /** Line item -> PR chứa line */
  lineToPr: Map<string, string>;
  /** Dòng TTMS (mọi trạng thái); chỉ APPROVED được tính là Committed */
  ttmsLines: { id: string; prLineId: string; totalVnd: Vnd; status: string }[];
  /** Dòng hợp đồng / PO (đã loại hợp đồng huỷ) */
  contractLines: { id: string; contractId: string; ttmsLineId: string; totalVnd: Vnd }[];
  /** Thanh toán đã PAID theo hợp đồng */
  payments: { contractId: string; amountVnd: Vnd; type: string }[];
}

export interface Figures { inApproval: Vnd; committed: Vnd; ordered: Vnd; paid: Vnd }
const zero = (): Figures => ({ inApproval: 0n, committed: 0n, ordered: 0n, paid: 0n });
const add = (a: Figures, b: Partial<Figures>) => {
  a.inApproval += b.inApproval ?? 0n; a.committed += b.committed ?? 0n; a.ordered += b.ordered ?? 0n; a.paid += b.paid ?? 0n;
};

export const IN_APPROVAL_TTMS = ['INTERNAL_REVIEW', 'INTERNAL_APPROVED', 'COMMITTEE_REVIEW'];

export interface ChainResult {
  /** Số liệu riêng của từng PR (không gồm PR con) */
  byPrOwn: Map<string, Figures>;
  /** Số liệu của PR gốc (gồm toàn bộ PR con) */
  byRoot: Map<string, Figures>;
  /** Số liệu từng hạng mục kế hoạch (đã chia theo tỷ lệ phân bổ) */
  byPlan: Map<string, Figures & { allocated: Vnd }>;
  /** Phần của PR gốc không gắn kế hoạch (Unplanned) */
  unplanned: Figures;
}

export function rootOf(prParent: Map<string, string | null>, prId: string): string {
  let cur = prId;
  for (let guard = 0; guard < 10; guard++) {
    const p = prParent.get(cur);
    if (!p) return cur;
    cur = p;
  }
  return cur;
}

export function computeChain(input: ChainInput): ChainResult {
  const byPrOwn = new Map<string, Figures>();
  const own = (pr: string) => { let f = byPrOwn.get(pr); if (!f) { f = zero(); byPrOwn.set(pr, f); } return f; };

  const ttmsById = new Map(input.ttmsLines.map((t) => [t.id, t]));
  for (const t of input.ttmsLines) {
    const pr = input.lineToPr.get(t.prLineId);
    if (!pr) continue;
    if (t.status === 'APPROVED') add(own(pr), { committed: t.totalVnd });
    else if (IN_APPROVAL_TTMS.includes(t.status)) add(own(pr), { inApproval: t.totalVnd });
  }

  const linesByContract = new Map<string, typeof input.contractLines>();
  for (const cl of input.contractLines) {
    const t = ttmsById.get(cl.ttmsLineId);
    const pr = t ? input.lineToPr.get(t.prLineId) : undefined;
    if (!pr) continue;
    add(own(pr), { ordered: cl.totalVnd });
    const arr = linesByContract.get(cl.contractId) ?? [];
    arr.push(cl);
    linesByContract.set(cl.contractId, arr);
  }

  const paidByContract = new Map<string, Vnd>();
  for (const pmt of input.payments) {
    const sign = pmt.type === 'REFUND' ? -1n : 1n;
    paidByContract.set(pmt.contractId, (paidByContract.get(pmt.contractId) ?? 0n) + sign * pmt.amountVnd);
  }
  for (const [contractId, paid] of paidByContract) {
    const lines = linesByContract.get(contractId);
    if (!lines?.length) continue;
    const parts = allocate(paid, lines.map((l) => l.totalVnd));
    lines.forEach((l, i) => {
      const pr = input.lineToPr.get(ttmsById.get(l.ttmsLineId)!.prLineId)!;
      add(own(pr), { paid: parts[i] });
    });
  }

  const byRoot = new Map<string, Figures>();
  for (const [pr, f] of byPrOwn) {
    const root = rootOf(input.prParent, pr);
    let r = byRoot.get(root);
    if (!r) { r = zero(); byRoot.set(root, r); }
    add(r, f);
  }

  const byPlan = new Map<string, Figures & { allocated: Vnd }>();
  const plan = (id: string) => { let f = byPlan.get(id); if (!f) { f = { ...zero(), allocated: 0n }; byPlan.set(id, f); } return f; };
  const linksByPr = new Map<string, { planId: string; allocated: Vnd }[]>();
  for (const l of input.links) {
    plan(l.planId).allocated += l.allocated;
    const arr = linksByPr.get(l.prId) ?? [];
    arr.push(l);
    linksByPr.set(l.prId, arr);
  }
  const unplanned = zero();
  for (const [root, f] of byRoot) {
    const links = (linksByPr.get(root) ?? []).slice().sort((a, b) => (a.planId < b.planId ? -1 : 1));
    if (!links.length) { add(unplanned, f); continue; }
    const w = links.map((l) => l.allocated);
    const parts = {
      inApproval: allocate(f.inApproval, w), committed: allocate(f.committed, w),
      ordered: allocate(f.ordered, w), paid: allocate(f.paid, w),
    };
    links.forEach((l, i) => add(plan(l.planId), {
      inApproval: parts.inApproval[i], committed: parts.committed[i], ordered: parts.ordered[i], paid: parts.paid[i],
    }));
  }
  return { byPrOwn, byRoot, byPlan, unplanned };
}

export const figuresToJson = (f: Partial<Figures & { allocated: Vnd }>) =>
  Object.fromEntries(Object.entries(f).map(([k, v]) => [`${toSnake(k)}_vnd`, String(v)]));
const toSnake = (s: string) => s.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);

/** Các PR trong tập `ids` không có tổ tiên nào cũng thuộc tập (PR con có PR cha trong tập thì không cộng thêm). */
export function topmostOf(prParent: Map<string, string | null>, ids: Iterable<string>): Set<string> {
  const set = new Set(ids);
  const out = new Set<string>();
  for (const id of set) {
    let cur = prParent.get(id) ?? null;
    let covered = false;
    for (let guard = 0; cur && guard < 10; guard++) {
      if (set.has(cur)) { covered = true; break; }
      cur = prParent.get(cur) ?? null;
    }
    if (!covered) out.add(id);
  }
  return out;
}

/**
 * Số liệu của một tập PR (ví dụ các PR liên kết một gói mua sắm) không cộng trùng:
 * chỉ lấy PR "cao nhất" trong tập, mỗi PR đó gồm số liệu riêng của nó và toàn bộ PR con / cháu.
 */
export function figuresForPrSet(prParent: Map<string, string | null>, byPrOwn: Map<string, Figures>, ids: Iterable<string>) {
  const effective = topmostOf(prParent, ids);
  const byPr = new Map<string, Figures>([...effective].map((id) => [id, zero()]));
  const total = zero();
  for (const [pr, f] of byPrOwn) {
    let cur: string | null = pr;
    for (let guard = 0; cur && guard < 11; guard++) {
      if (effective.has(cur)) { add(byPr.get(cur)!, f); add(total, f); break; }
      cur = prParent.get(cur) ?? null;
    }
  }
  return { effective, byPr, total };
}
