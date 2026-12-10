# Attention Digest Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Việc cần chú ý" theo người dùng (API + màn hình + thẻ Dashboard + công cụ Copilot) và thông báo tóm tắt mỗi sáng ngày làm việc.

**Architecture:** Module mới `backend/src/modules/attention/` gồm logic thuần (`rules.ts`), truy vấn theo phạm vi (`service.ts`), job tóm tắt (`digest.ts`), route (`routes.ts`). Tóm tắt đi qua Notification Engine (sự kiện `ATTENTION_DIGEST`, mẫu vi/en, quy tắc seed). Flutter thêm màn hình `/attention`, thẻ Dashboard, route cho thông báo tóm tắt.

**Tech Stack:** Fastify + TypeBox, PostgreSQL 16, Vitest; Flutter (material_ui, go_router, provider).

**Spec:** `docs/superpowers/specs/2026-12-10-attention-digest-design.md` (mục 6 và mục 9 điều chỉnh sau duyệt).

## Global Constraints

- Truy vấn tham số hoá qua `SqlParams`; phạm vi qua `prAccessCond(p,'pr.read',..)`, `taskAccessCond(p,'task.read',..)`, `ttmsAccessCond(p,'ttms.read',..)`, `contractReadCond(p,..)`.
- Ghi dữ liệu kèm `writeAudit` trong cùng `withTx`. Migration mới: `backend/migrations/063_attention_digest.sql` (không sửa file cũ).
- Không quyền mới. Tiền là chuỗi, không float.
- Giờ Việt Nam UTC+7 cho ngày tóm tắt; gửi khi giờ VN ≥ `attention.digest_time` (mặc định "07:30"), chỉ ngày làm việc (`isBusinessDay` + `loadCalendar`).
- Ngưỡng: `attention.due_soon_days` (mặc định 2), `sla.at_risk_ratio`, `notification.contract_expiry_days`, `notification.contract_notice_days`, `notification.payment_upcoming_days`.
- Thông báo: số đếm + tối đa 5 việc khẩn nhất **không mật**; hồ sơ mật chỉ đếm.
- i18n mọi chuỗi trong `vi` và `en`; không glyph mũi tên/emoji. Giữ `DesignerCredit`.

## Review Focus

1. Người có cả phạm vi rộng và là người phụ trách: một hồ sơ chỉ xuất hiện **một lần** (nhóm "Của tôi" ưu tiên). Test: `dedupes items that are both mine and in scope`.
2. TTMS chờ duyệt theo **vai trò** (không gán người cụ thể) phải hiện cho người có vai trò đó. Test: `approval by role appears for role holders`.
3. Hai lượt `runDigest` song song không tạo hai thông báo. Test: `concurrent digest runs create one notification`.
4. Người dùng không có quyền đọc nào (admin) nhận danh sách rỗng, không lỗi 403/500. Test: `admin without business read gets empty list`.
5. Thông báo không chứa mã/tiêu đề hồ sơ mật. Test: `digest body never names confidential records`.

---

### Task 1: Migration, seed, rules thuần

**Files:**
- Create: `backend/migrations/063_attention_digest.sql`, `backend/src/modules/attention/rules.ts`, `backend/test/unit/attention-rules.test.ts`
- Modify: `backend/src/modules/notifications/engine.ts` (thêm `'ATTENTION_DIGEST'` vào `EVENTS`), `backend/src/db/seed-notifications.ts` (mẫu `ATTENTION_DIGEST` vi/en, quy tắc `ATTENTION_DIGEST` gửi `d('owner')`, `send_email=false`; settings `attention.digest_enabled`=true, `attention.digest_time`="07:30", `attention.due_soon_days`=2)

**Interfaces — Produces:**
- Bảng `attention_digests(user_id uuid FK users, digest_date date, counts jsonb, created_at timestamptz, PK(user_id,digest_date))`; bảng `attention_prefs(user_id uuid PK FK users, digest_enabled boolean NOT NULL DEFAULT true, updated_at)`; dòng `nav_menus` `M01_ATTENTION` (cha `M01_OVERVIEW`, route `/attention`, icon `pending_actions`, permission NULL, sort 3).
- `type Severity = 'OVERDUE'|'DUE_SOON'|'UPCOMING'`; `type AttentionKind = 'SLA'|'PR_DEADLINE'|'TASK_DEADLINE'|'APPROVAL'|'CONTRACT_EXPIRY'|'CONTRACT_NOTICE'|'PAYMENT_DUE'`
- `vnClock(now: Date): { date: string; minutes: number }` (ngày và phút trong ngày theo UTC+7)
- `parseHhmm(v: unknown, fallback = 450): number`
- `dayDiff(from: string, to: string): number`
- `deadlineSeverity(daysLeft: number, dueSoonDays: number): Severity | null` (âm → OVERDUE; ≤ dueSoonDays → DUE_SOON; còn lại null)
- `sortItems<T extends {severity; due_date}>(items: T[]): T[]` (mức rồi ngày tăng dần, null cuối)
- `summarize(items, lang, max = 5): { counts: Record<Severity, number>; total; mine; top: string[]; more: number }` — `top` bỏ qua mục `confidential`.

- [ ] Viết unit test: `vnClock` (00:30Z → cùng ngày, 17:00Z → ngày hôm sau), `deadlineSeverity(-1,2)='OVERDUE'`, `(2,2)='DUE_SOON'`, `(3,2)=null`, `sortItems`, `summarize` bỏ hồ sơ mật khỏi `top` nhưng vẫn đếm.
- [ ] Chạy `SKIP_DB_SETUP=true npx vitest run test/unit/attention-rules.test.ts` → FAIL.
- [ ] Viết migration, rules, seed; chạy lại → PASS; `npm run typecheck`.
- [ ] Commit.

### Task 2: Service + routes

**Files:** Create `backend/src/modules/attention/service.ts`, `routes.ts`, `backend/test/api/attention.test.ts`; Modify `backend/src/app.ts` (đăng ký `/api/v1/attention`).

**Interfaces — Produces:**
- `interface AttentionItem { key: string; kind: AttentionKind; severity: Severity; group: 'MINE'|'SCOPE'; entity: 'pr'|'task'|'ttms'|'contract'; entity_id: string; code: string; title: string; status: string|null; due_date: string|null; days: number|null; reason_code: string; reason_args: Record<string,string|number>; owner_name: string|null; confidential: boolean; amount_due_vnd?: string; route: string }`
- `attentionFor(c: DbClient, p: Principal, now?: Date): Promise<{ as_of: string; date: string; counts: Record<Severity,number>; total: number; items: AttentionItem[]; truncated: boolean }>` (tối đa 200 mục sau sắp xếp)
- `GET /attention` → kết quả trên + `reason` đã dịch theo `preferred_language`; `GET /attention/preferences` → `{digest_enabled}`; `PUT /attention/preferences {digest_enabled:boolean}` → ghi `attention_prefs` + `writeAudit(action 'attention.preferences')`.
- Route: pr `/prs/{id}`, task `/tasks?open={id}`, ttms `/ttms?open={id}`, contract (gồm thanh toán) `/contracts?open={id}`.

Tests (API, dữ liệu demo + bản ghi tạo trong test): buyer thấy PR quá hạn của mình (MINE), không thấy PR ngoài phạm vi; manager thấy cùng PR ở SCOPE; Review Focus 1, 2, 4; task quá hạn; hợp đồng sắp hết hạn; không có `amount_due_vnd` khi thiếu `payment.read`; preferences PUT ghi audit.

### Task 3: Digest job + Copilot tool

**Files:** Create `backend/src/modules/attention/digest.ts`, test thêm vào `attention.test.ts`; Modify `backend/src/server.ts` (timer `ATTENTION_DIGEST_INTERVAL_MIN`, mặc định 15), `backend/src/modules/ai/tools.ts` (`get_my_attention`, level 1, feature `DATA_QUERY`, `requires: () => true`).

**Interfaces — Produces:** `runDigest(pool: pg.Pool, now?: Date): Promise<{ sent: number; skipped: number; reason?: 'DISABLED'|'NOT_WORKING_DAY'|'TOO_EARLY' }>`

Tests: trước giờ → TOO_EARLY; ngày nghỉ → NOT_WORKING_DAY; gửi một lần/người/ngày kể cả hai lượt song song (Review Focus 3); người tắt không nhận; người không có việc không nhận; nội dung không chứa mã hồ sơ mật (Review Focus 5); thông báo có `event='ATTENTION_DIGEST'`, `link` trỏ `/#/attention`.

### Task 4: Flutter

**Files:** Create `frontend/lib/screens/attention_screen.dart`, `frontend/lib/core/i18n_attention.dart`, `frontend/test/attention_test.dart`; Modify `frontend/lib/core/i18n.dart` (trải `attentionVi/En`), `frontend/lib/main.dart` (route `/attention`), `frontend/lib/screens/notification_screens.dart` (`notificationRoute`: event `ATTENTION_DIGEST` → `/attention`), `frontend/lib/screens/dashboard_screen.dart` (thẻ `AttentionSummaryCard`).

Widget test: màn hình hiện hai nhóm, nhãn mức, lý do; lọc theo loại; bấm mục điều hướng đúng route; công tắc gọi `PUT /attention/preferences`; thẻ Dashboard hiện 3 số đếm. Chạy qua CI (môi trường này không có Flutter).

### Task 5: Docs, PMO, test report

`docs/18-attention-digest.md` (hoặc bổ sung `docs/10`), `CHANGELOG.md`, `PROJECT_STATUS.md`, `pmo/data/requirements.csv` + `python3 pmo/generate.py`, `docs/test-reports/attention-digest.md` với kết quả thật; chạy toàn bộ backend test.
