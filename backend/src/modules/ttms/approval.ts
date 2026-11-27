/**
 * Logic thuần (không DB) cho phê duyệt TTMS: chọn bước nội bộ theo quy tắc và dựng các bước HĐQLMS.
 * Bước có cùng step_no trong cùng giai đoạn được xử lý SONG SONG; khác step_no thì TUẦN TỰ.
 */
export interface RuleRow {
  stage: 'INTERNAL' | 'COMMITTEE';
  category_id: string | null;
  purchase_type: string | null;
  min_amount_vnd: string;
  max_amount_vnd: string | null;
  step_no: number;
  required_role_code: string;
}

export interface PlannedStep {
  stage: 'INTERNAL' | 'COMMITTEE';
  step_no: number;
  required_role_code: string | null;
  seat?: string;
  assigned_user_id?: string;
}

/**
 * Chọn quy tắc nội bộ khớp giá trị TTMS. Ưu tiên quy tắc cụ thể nhất:
 * (ngành hàng + loại mua sắm) > (ngành hàng) > (loại mua sắm) > (chung). Chỉ dùng 1 nhóm quy tắc.
 */
export function selectInternalSteps(rules: RuleRow[], totalVnd: bigint, categoryIds: string[], purchaseTypes: string[]): PlannedStep[] {
  const inRange = rules.filter((r) => r.stage === 'INTERNAL' && BigInt(r.min_amount_vnd) <= totalVnd
    && (r.max_amount_vnd === null || totalVnd < BigInt(r.max_amount_vnd)));
  const cats = new Set(categoryIds);
  const types = new Set(purchaseTypes);
  const tiers: ((r: RuleRow) => boolean)[] = [
    (r) => r.category_id !== null && cats.has(r.category_id) && r.purchase_type !== null && types.has(r.purchase_type),
    (r) => r.category_id !== null && cats.has(r.category_id) && r.purchase_type === null,
    (r) => r.category_id === null && r.purchase_type !== null && types.has(r.purchase_type),
    (r) => r.category_id === null && r.purchase_type === null,
  ];
  for (const t of tiers) {
    const picked = inRange.filter(t);
    if (picked.length) {
      // gộp trùng (cùng bước, cùng vai trò) khi TTMS có nhiều ngành hàng
      const seen = new Set<string>();
      return picked
        .sort((a, b) => a.step_no - b.step_no || a.required_role_code.localeCompare(b.required_role_code))
        .filter((r) => { const k = `${r.step_no}:${r.required_role_code}`; if (seen.has(k)) return false; seen.add(k); return true; })
        .map((r) => ({ stage: 'INTERNAL', step_no: r.step_no, required_role_code: r.required_role_code }));
    }
  }
  return [];
}

export const COMMITTEE_SEATS = ['MEMBER_1', 'MEMBER_2', 'MEMBER_3', 'VICE_CHAIR', 'CHAIR'] as const;
export const SEAT_ROLE: Record<string, string> = {
  MEMBER_1: 'COMMITTEE', MEMBER_2: 'COMMITTEE', MEMBER_3: 'COMMITTEE', VICE_CHAIR: 'COMMITTEE_VICE_CHAIR', CHAIR: 'COMMITTEE_CHAIR',
};

/** HĐQLMS: 3 thành viên (song song hoặc tuần tự) → Phó Chủ tịch → Chủ tịch (phê duyệt cuối). */
export function buildCommitteeSteps(seats: Record<string, string>, mode: 'parallel' | 'sequential'): PlannedStep[] {
  for (const s of COMMITTEE_SEATS) if (!seats[s]) throw new Error(`Committee seat ${s} is not configured`);
  const steps: PlannedStep[] = [];
  ['MEMBER_1', 'MEMBER_2', 'MEMBER_3'].forEach((seat, i) => steps.push({
    stage: 'COMMITTEE', step_no: mode === 'parallel' ? 1 : i + 1, required_role_code: SEAT_ROLE[seat], seat, assigned_user_id: seats[seat],
  }));
  const next = mode === 'parallel' ? 2 : 4;
  steps.push({ stage: 'COMMITTEE', step_no: next, required_role_code: SEAT_ROLE.VICE_CHAIR, seat: 'VICE_CHAIR', assigned_user_id: seats.VICE_CHAIR });
  steps.push({ stage: 'COMMITTEE', step_no: next + 1, required_role_code: SEAT_ROLE.CHAIR, seat: 'CHAIR', assigned_user_id: seats.CHAIR });
  return steps;
}

export interface ApprovalState { id: string; stage: string; step_no: number; status: string }

/** Sau khi 1 bước được duyệt: còn bước song song đang chờ không, và bước tiếp theo (cùng giai đoạn) là gì. */
export function nextAfterApproval(rows: ApprovalState[], approvedId: string): { waitParallel: boolean; nextStage: string | null; nextStep: number | null } {
  const cur = rows.find((r) => r.id === approvedId)!;
  const stillPending = rows.some((r) => r.id !== approvedId && r.stage === cur.stage && r.step_no === cur.step_no && r.status === 'pending');
  if (stillPending) return { waitParallel: true, nextStage: null, nextStep: null };
  const waiting = rows.filter((r) => r.status === 'waiting');
  const sameStage = waiting.filter((r) => r.stage === cur.stage).sort((a, b) => a.step_no - b.step_no);
  if (sameStage.length) return { waitParallel: false, nextStage: cur.stage, nextStep: sameStage[0].step_no };
  const committee = waiting.filter((r) => r.stage === 'COMMITTEE').sort((a, b) => a.step_no - b.step_no);
  if (cur.stage === 'INTERNAL' && committee.length) return { waitParallel: false, nextStage: 'COMMITTEE', nextStep: committee[0].step_no };
  return { waitParallel: false, nextStage: null, nextStep: null };
}
