import { describe, expect, it } from 'vitest';
import {
  checkRecordData, dryRunAutomation, formulaOrder, previewForm, simulateWorkflow, validateAutomation, validateFieldSet, validateWorkflow, workflowApplies,
  type FieldSetPayload, type WorkflowPayload,
} from '../../src/modules/config/kinds.js';

const fieldSet: FieldSetPayload = {
  entity: 'pr',
  fields: [
    { key: 'qty', label_vi: 'Số lượng', type: 'NUMBER', required: true, validation: { min: 1, max: 10000 } },
    { key: 'unit_price', label_vi: 'Đơn giá', type: 'CURRENCY', required: true },
    { key: 'vat_rate', label_vi: 'Thuế VAT (%)', type: 'PERCENTAGE', default: '10' },
    { key: 'total', label_vi: 'Thành tiền gồm VAT', type: 'FORMULA', formula: 'ROUND(qty * unit_price * (1 + vat_rate / 100), 0)' },
    { key: 'over_budget', label_vi: 'Vượt ngân sách', type: 'CALCULATED', formula: 'total > rec.budget_amount' },
    { key: 'channel', label_vi: 'Hình thức', type: 'DROPDOWN', options: [{ value: 'NEW', label_vi: 'Mua mới' }, { value: 'RENEW', label_vi: 'Tái ký' }, { value: 'URGENT', label_vi: 'Khẩn cấp' }] },
    { key: 'urgent_reason', label_vi: 'Lý do khẩn cấp', type: 'LONG_TEXT', visible_if: 'channel = "URGENT"', required: true },
    { key: 'vendor_email', label_vi: 'Email NCC', type: 'TEXT', validation: { preset: 'EMAIL' } },
    { key: 'items', label_vi: 'Bảng hạng mục', type: 'DYNAMIC_TABLE', columns: [
      { key: 'name', label_vi: 'Tên', type: 'TEXT', required: true }, { key: 'amount', label_vi: 'Số tiền', type: 'CURRENCY' },
    ] },
    { key: 'internal_note', label_vi: 'Ghi chú nội bộ', type: 'TEXT', view_permission: 'pr.view_financial', edit_permission: 'pr.approve' },
  ],
};

describe('Custom Field Set validation', () => {
  it('layout: groups must be declared, unique and labelled; width is full or half', () => {
    const base = { entity: 'pr', fields: [{ key: 'qty', label_vi: 'Số lượng', type: 'NUMBER', group: 'commercial', width: 'half' }] };
    expect(validateFieldSet({ ...base, groups: [{ key: 'commercial', label_vi: 'Thương mại', collapsed: false }] }).valid).toBe(true);
    // không khai báo groups: giữ tương thích, group được hiểu là nhãn tự do
    expect(validateFieldSet(base).valid).toBe(true);
    const undeclared = validateFieldSet({ ...base, groups: [{ key: 'finance', label_vi: 'Tài chính' }] });
    expect(undeclared.valid).toBe(false);
    expect(undeclared.issues.map((i) => i.path)).toContain('fields[0].group');
    const dup = validateFieldSet({ ...base, groups: [{ key: 'commercial', label_vi: 'A' }, { key: 'commercial', label_vi: 'B' }] });
    expect(dup.issues.some((i) => i.path === 'groups[1].key')).toBe(true);
    expect(validateFieldSet({ ...base, groups: [{ key: 'commercial', label_vi: ' ' }] }).valid).toBe(false);
    expect(validateFieldSet({ ...base, groups: [{ key: 'Bad Key', label_vi: 'X' }] }).valid).toBe(false);
    expect(validateFieldSet({ ...base, groups: 'commercial' }).valid).toBe(false);
    const w = validateFieldSet({ entity: 'pr', fields: [{ key: 'qty', label_vi: 'Số lượng', type: 'NUMBER', width: 'third' }] });
    expect(w.issues.map((i) => i.path)).toContain('fields[0].width');
  });

  it('previewForm: visibility and editability follow field permissions and record read / update permissions', () => {
    const rw = { 'pr.read': 'team', 'pr.update': 'own' };
    const p = previewForm(fieldSet, rw);
    expect(p.record_access).toEqual({ read: true, update: true, read_scope: 'team', update_scope: 'own' });
    const by = Object.fromEntries(p.fields.map((f) => [f.key, f]));
    expect(by.qty).toMatchObject({ visible: true, editable: true });
    expect(by.total).toMatchObject({ visible: true, editable: false });
    expect(by.internal_note).toMatchObject({ visible: false, editable: false });
    const fin = previewForm(fieldSet, { ...rw, 'pr.view_financial': 'all' });
    expect(fin.fields.find((f) => f.key === 'internal_note')).toMatchObject({ visible: true, editable: false });
    const all = previewForm(fieldSet, { ...rw, 'pr.view_financial': 'all', 'pr.approve': 'all' });
    expect(all.fields.find((f) => f.key === 'internal_note')).toMatchObject({ visible: true, editable: true });
    // không có quyền cập nhật hồ sơ: chỉ xem; không có quyền đọc hồ sơ: không thấy gì
    expect(previewForm(fieldSet, { 'pr.read': 'all' }).fields.every((f) => !f.editable)).toBe(true);
    expect(previewForm(fieldSet, { 'pr.update': 'all' }).fields.every((f) => !f.visible && !f.editable)).toBe(true);
    // đối tượng chưa nhập dữ liệu (vendor): chỉ xét quyền của từng trường
    const vendor = previewForm({ entity: 'vendor', fields: [{ key: 'tier', label_vi: 'Hạng', type: 'TEXT' }] }, {});
    expect(vendor.record_access).toBeNull();
    expect(vendor.fields[0]).toMatchObject({ visible: true, editable: true });
    expect(previewForm({ ...fieldSet, fields: [...fieldSet.fields, { key: 'old', label_vi: 'Cũ', type: 'TEXT', deprecated: true }] }, rw).fields.some((f) => f.key === 'old')).toBe(false);
  });

  it('valid set passes; formula order resolves dependencies', () => {
    const r = validateFieldSet(fieldSet);
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(r.valid).toBe(true);
    const o = formulaOrder(fieldSet.fields).order;
    expect(o.indexOf('total')).toBeLessThan(o.indexOf('over_budget'));
  });

  it('detects duplicate keys, base-field clash, bad types, missing options, unknown refs, circular formulas', () => {
    const bad = validateFieldSet({
      entity: 'pr',
      fields: [
        { key: 'a', label_vi: 'A', type: 'FORMULA', formula: 'b + 1' },
        { key: 'b', label_vi: 'B', type: 'FORMULA', formula: 'a + 1' },
        { key: 'a', label_vi: 'A2', type: 'TEXT' },
        { key: 'status', label_vi: 'Trùng gốc', type: 'TEXT' },
        { key: 'x', label_vi: 'X', type: 'MAGIC' as any },
        { key: 'dd', label_vi: 'DD', type: 'DROPDOWN' },
      ],
    });
    expect(bad.valid).toBe(false);
    const msgs = bad.issues.map((i) => i.message).join(' | ');
    expect(msgs).toMatch(/Trùng mã trường a/);
    expect(msgs).toMatch(/trùng trường gốc/);
    expect(msgs).toMatch(/Loại trường không hỗ trợ/);
    expect(msgs).toMatch(/Cần ít nhất 1 lựa chọn/);
    const cyc = validateFieldSet({ entity: 'pr', fields: [
      { key: 'aa', label_vi: 'A', type: 'FORMULA', formula: 'bb + 1' }, { key: 'bb', label_vi: 'B', type: 'FORMULA', formula: 'cf.aa * 2' },
    ] });
    expect(cyc.issues.map((i) => i.message).join()).toMatch(/tham chiếu vòng/);
    const unk = validateFieldSet({ entity: 'pr', fields: [{ key: 'aa', label_vi: 'A', type: 'FORMULA', formula: 'nope + rec.not_a_column' }] });
    expect(unk.issues.map((i) => i.message)).toEqual(expect.arrayContaining(['Trường không tồn tại: nope', 'Trường không tồn tại: rec.not_a_column']));
  });

  it('rejects arbitrary regex (ReDoS), unknown permissions, unsupported entity, code in formula', () => {
    const r = validateFieldSet({ entity: 'spaceship', fields: [
      { key: 'a', label_vi: 'A', type: 'TEXT', validation: { pattern: '(a+)+$' } as any },
      { key: 'b', label_vi: 'B', type: 'TEXT', view_permission: 'god.mode' },
      { key: 'c', label_vi: 'C', type: 'FORMULA', formula: 'process.mainModule.require("child_process")' },
    ] });
    const msgs = r.issues.map((i) => i.message).join(' | ');
    expect(msgs).toMatch(/Đối tượng không hỗ trợ/);
    expect(msgs).toMatch(/biểu thức chính quy/);
    expect(msgs).toMatch(/Quyền không tồn tại/);
  });
});

describe('Record data check + server-side calculation', () => {
  it('computes formulas, applies defaults, validates types and conditional required', () => {
    const ok = checkRecordData(fieldSet, { qty: '3', unit_price: '1500000.50', channel: 'NEW', items: [{ name: 'Laptop', amount: '1000.00' }] }, { budget_amount: '4000000' });
    expect(ok.errors).toEqual([]);
    expect(ok.data.vat_rate).toBe('10');
    expect(ok.data.total).toBe('4950002');
    expect(ok.data.over_budget).toBe(true);
    expect(ok.data.urgent_reason).toBe(null); // ẩn -> không lưu

    const bad = checkRecordData(fieldSet, { qty: '0', unit_price: '12.345', channel: 'URGENT', vendor_email: 'not-an-email', items: [{ amount: 'x', extra: 1 }], total: '999' });
    const fields = bad.errors.map((e) => e.field);
    expect(fields).toEqual(expect.arrayContaining(['qty', 'unit_price', 'vendor_email', 'items[0].name', 'items[0].amount', 'items[0].extra', 'urgent_reason']));
    // client không ghi đè được trường công thức
    expect(bad.data.total).not.toBe('999');
    const unknown = checkRecordData(fieldSet, { hacker: 1, qty: '1', unit_price: '1' });
    expect(unknown.errors.map((e) => e.field)).toContain('hacker');
  });

  it('deprecated fields do not accept new data', () => {
    const set: FieldSetPayload = { entity: 'task', fields: [{ key: 'old', label_vi: 'Cũ', type: 'TEXT', deprecated: true }] };
    expect(checkRecordData(set, { old: 'x' }).errors[0]!.message).toMatch(/ngừng sử dụng/);
  });
});

describe('Automation rule validation', () => {
  const rule = {
    trigger: { event: 'PR_RECEIVED' },
    condition: 'vars.priority = "urgent"',
    actions: [
      { type: 'NOTIFY', recipients: [{ type: 'role', value: 'MANAGER' }, { type: 'dynamic', value: 'pic' }], title: 'PR khẩn {{code}} vừa được tiếp nhận' },
      { type: 'CREATE_TASK', assignee: { type: 'dynamic', value: 'pic' }, title: 'Kiểm tra checklist {{code}}', due_in_days: 1 },
    ],
  };
  it('valid rule passes; dry run respects condition', () => {
    expect(validateAutomation(rule)).toEqual({ valid: true, issues: [] });
    const hit = dryRunAutomation(rule, { event: 'PR_RECEIVED', vars: { priority: 'urgent', code: 'PR-1' } });
    expect(hit.would_run).toBe(true);
    expect(hit.actions[0].title).toBe('PR khẩn PR-1 vừa được tiếp nhận');
    expect(dryRunAutomation(rule, { event: 'PR_RECEIVED', vars: { priority: 'low' } }).would_run).toBe(false);
  });
  it('blocks human-authority actions (approve / pay / commit), unknown events and bad recipients', () => {
    for (const t of ['APPROVE', 'PAY', 'COMMIT', 'SIGN', 'approve']) {
      const r = validateAutomation({ ...rule, actions: [{ type: t }] });
      expect(r.valid).toBe(false);
      expect(r.issues[0]!.message).toMatch(/thẩm quyền con người/);
    }
    expect(validateAutomation({ ...rule, trigger: { event: 'NUKE' } }).valid).toBe(false);
    expect(validateAutomation({ ...rule, actions: [{ type: 'NOTIFY', recipients: [{ type: 'dynamic', value: 'everyone' }], title: 'x' }] }).valid).toBe(false);
    expect(validateAutomation({ ...rule, condition: 'secret.value > 1' }).valid).toBe(false);
  });
});

const wf: WorkflowPayload = {
  applies_to: { entity: 'pr', purchase_types: ['it'], min_amount_vnd: '100000000' },
  nodes: [
    { id: 'start', type: 'START', name: 'Bắt đầu' },
    { id: 'intake', type: 'TASK', name: 'Tiếp nhận', sla_days: 2, assignee: { type: 'role', value: 'TEAM_LEAD' } },
    { id: 'route', type: 'CONDITION', name: 'Theo giá trị' },
    { id: 'split', type: 'PARALLEL_SPLIT', name: 'Thẩm định song song' },
    { id: 'it_review', type: 'TASK', name: 'CNTT thẩm định', sla_days: 5, assignee: { type: 'role', value: 'TEAM_LEAD' } },
    { id: 'fin_review', type: 'TASK', name: 'Tài chính thẩm định', sla_days: 3, assignee: { type: 'role', value: 'FINANCE' } },
    { id: 'join', type: 'PARALLEL_JOIN', name: 'Hợp nhánh' },
    { id: 'committee', type: 'APPROVAL', name: 'HĐQLMS', sla_days: 5, approval: { mode: 'SEQUENTIAL', approvers: [{ type: 'role', value: 'COMMITTEE' }] }, maker_checker: true },
    { id: 'manager', type: 'APPROVAL', name: 'Trưởng phòng duyệt', sla_days: 2, approval: { mode: 'ANY', approvers: [{ type: 'role', value: 'MANAGER' }] } },
    { id: 'end', type: 'END', name: 'Hoàn tất' },
  ],
  edges: [
    { from: 'start', to: 'intake' }, { from: 'intake', to: 'route' },
    { from: 'route', to: 'split', condition: 'pr.budget_amount_vnd >= 5000000000', label: '≥ 5 tỷ' },
    { from: 'route', to: 'manager' },
    { from: 'split', to: 'it_review' }, { from: 'split', to: 'fin_review' },
    { from: 'it_review', to: 'join' }, { from: 'fin_review', to: 'join' },
    { from: 'join', to: 'committee' }, { from: 'committee', to: 'end' }, { from: 'committee', to: 'intake', kind: 'RETURN' },
    { from: 'manager', to: 'end' }, { from: 'manager', to: 'intake', kind: 'REJECT' },
  ],
};

describe('Workflow definition validation + simulation', () => {
  it('valid workflow passes and simulation follows the branch with SLA', () => {
    const r = validateWorkflow(wf);
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([]);
    const big = simulateWorkflow(wf, { pr: { budget_amount_vnd: '6000000000' } });
    expect(big.reached_end).toBe(true);
    expect(big.path.map((s) => s.id)).toEqual(['start', 'intake', 'route', 'split', 'it_review', 'fin_review', 'join', 'committee', 'end']);
    expect(big.total_sla_days).toBe(2 + 5 + 5); // nhánh song song tính nhánh dài nhất (5)
    const small = simulateWorkflow(wf, { pr: { budget_amount_vnd: '200000000' } });
    expect(small.path.map((s) => s.id)).toEqual(['start', 'intake', 'route', 'manager', 'end']);
    expect(small.total_sla_days).toBe(4);
  });
  it('detects dead ends, deadlock, missing default branch, infinite loops, unknown fields', () => {
    const deadEnd = validateWorkflow({ ...wf, edges: wf.edges.filter((e) => !(e.from === 'manager' && e.to === 'end')) });
    expect(deadEnd.issues.map((i) => i.message).join()).toMatch(/ngõ cụt|deadlock/);
    const noDefault = validateWorkflow({ ...wf, edges: wf.edges.map((e) => (e.from === 'route' && e.to === 'manager' ? { ...e, condition: 'pr.budget_amount_vnd < 5000000000' } : e)) });
    expect(noDefault.issues.map((i) => i.message).join()).toMatch(/nhánh mặc định/);
    const loop = validateWorkflow({ ...wf, edges: [...wf.edges.filter((e) => !(e.from === 'manager')), { from: 'manager', to: 'intake' }, { from: 'manager', to: 'end' }] });
    expect(loop.valid).toBe(false);
    const unknown = validateWorkflow({ ...wf, edges: wf.edges.map((e) => (e.condition ? { ...e, condition: 'pr.salary > 1' } : e)) });
    expect(unknown.issues.map((i) => i.message).join()).toMatch(/Trường không tồn tại: pr.salary/);
    const twoStarts = validateWorkflow({ ...wf, nodes: [...wf.nodes, { id: 'start2', type: 'START', name: 'B2' }] });
    expect(twoStarts.issues.map((i) => i.message).join()).toMatch(/đúng 1 bước START/);
  });
  it('applies_to filters by purchase type and amount', () => {
    expect(workflowApplies(wf, { pr_type: 'it', budget_amount_vnd: '150000000' })).toBe(true);
    expect(workflowApplies(wf, { pr_type: 'goods', budget_amount_vnd: '150000000' })).toBe(false);
    expect(workflowApplies(wf, { pr_type: 'it', budget_amount_vnd: '99999999' })).toBe(false);
  });
});
