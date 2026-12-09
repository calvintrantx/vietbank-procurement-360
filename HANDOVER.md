# HANDOVER

## Bàn giao v0.2.0 (09/12/2026)

- Trạng thái và việc còn lại: `PROJECT_STATUS.md` mục đầu. Kết quả test: `docs/test-reports/release-0.2.0-2026-12-09.md`.
- Thay đổi thẩm quyền: TTMS dùng chung **Approval Matrix** với PR (`selectTtmsMatrixSteps` trong `backend/src/modules/ttms/approval.ts`). Bảng `approval_rules` ngừng dùng (giữ để tra cứu, PUT trả 410). Sửa cấp duyệt TTMS = sửa Approval Matrix qua màn hình cấu hình (Maker-Checker).
- Migration mới: `017_ttms_unified_matrix.sql`. Core còn trống 018–029, AI 035+, Menu 063+.
- Bản cài: tag `v0.2.0` kích hoạt `release.yml` (Web, Windows Setup.exe, APK/AAB ký, iOS chưa ký). Mặc định `API_BASE_URL=http://192.168.2.243:8080/api/v1` (máy chủ thử trên laptop Calvin); bản chính thức đặt biến repo `API_BASE_URL`.
- Môi trường cloud: Flutter tải về `/opt/fl/flutter` (storage.googleapis.com truy cập được); Docker `nohup dockerd &`; bundle LAN `FLUTTER=/opt/fl/flutter/bin/flutter CORP_CA=/root/.ccr/ca-bundle.crt deploy/lan/build-bundle.sh`.


## PMO 28/11/2026 (Master Requirements Reconciliation)

- Nguồn sự thật duy nhất cho yêu cầu, task, rủi ro, quyết định, kiểm thử: `pmo/data/*.csv`. Sinh lại toàn bộ báo cáo: `python3 pmo/generate.py` (cần openpyxl, python-docx, matplotlib).
- Register: **251 yêu cầu** (1 Superseded), trong đó 55 yêu cầu Menu Restructuring `REQ-MN-001…055` (ID cũ R-080…R-133), 16 yêu cầu Verified. WBS 243 task, effort còn lại **811–1674 ngày công** (range, không phải deadline).
- Báo cáo: pmo/output/ (7 xlsx: Master_Requirements_Register, Project_Master_Tracker, Requirements_Traceability_Matrix, Development_Roadmap, Quality_Assurance_and_Test_Tracker, Risk_and_Issue_Register, Final_Release_Checklist; 2 docx: Project_Status_and_Execution_Plan, Master_Software_Description_and_System_Specification).
- Lỗi mở: 6 defect (1 High: DEF-002; DEF-001 đã sửa trên main 9b5c86d). Release checklist Must đạt 2/26. Mức hiện tại: **Development In Progress**, chưa Release Candidate.
- Câu hỏi chờ Calvin: 0 mục. Ngày 29/11 Calvin ủy quyền "làm theo khuyến nghị nếu hợp lý": chốt D-22…D-30 (xem `DECISION_LOG.md`). Còn chờ **dữ liệu/hành động** (không phải quyết định): Q-01 quy chế thẩm quyền, Q-11 KPI do Phòng Mua sắm xác nhận, hạ tầng/chứng thư/hộp thư/thông số tích hợp do CNTT/Vietbank cung cấp (BLK-001…009).
- Checkpoint PMO: nhánh `docs/pmo-master-register`. Phiên sau tiếp tục bằng cách sửa CSV trong `pmo/data/` (đổi requirements thì chạy `python3 pmo/tools/build_tasks.py pmo/data` để sinh lại tasks.csv) rồi chạy `pmo/generate.py`, sau đó `recalc.py` cho xlsx (phải 0 lỗi công thức).
- Quy ước ID: `REQ-<nhóm>-nnn` trong Register; ID cũ `R-nnn` trong `REQUIREMENTS_MATRIX.csv` (R-001…038 main, R-039…044 PR #2 AI, R-045…079 PR #3 Admin Studio, R-080…133 Menu). Câu hỏi chờ quyết định dùng `Q-nn` để không trùng `D-nn` trong DECISION_LOG. Acceptance test Menu: `AT-MN-01…35`.
- Thread song song: Admin Studio (PR #3 đã merge main 28/11, migration 040), Tái cấu trúc menu (nhánh feature/menu-restructure, migration 050–069). Khi họ báo tiến độ, cập nhật Development/Integration/Test Status và Evidence trong requirements.csv.

Cập nhật 28/11/2026 (lúc 07:30 UTC). Đọc theo thứ tự: CLAUDE.md, MASTER_REQUIREMENTS.md, PROJECT_STATUS.md, DEVELOPMENT_BACKLOG.md, ISSUE_REGISTER.md, TEST_REPORT.md.

## Cập nhật 05/12: Tái cấu trúc Menu, Phase MN-4b (nhánh `feature/menu-mn4b-sourcing`, PR xếp chồng trên MN-4a)

- NCC đủ điều kiện: `backend/src/modules/rfq/eligibility.ts` (`vendorEligibility`, CTE ngành cha), bảng `vendor_categories`. **Khi triển khai: duyệt ngành hàng cho NCC trước**, nếu không mọi lời mời theo RFx có ngành hàng phải đi diện ngoại lệ.
- Chính sách chi phí tránh được và mẫu văn bản là 2 kind Studio mới (`backend/src/modules/config/documents.ts`). Mặc định bình quân báo giá ban đầu, `finance_confirmed = false` cho tới khi Khối Tài chính xác nhận (D-32).
- Route MN-4b nằm trong `backend/src/modules/rfq/routes-mn4b.ts` (đăng ký không prefix, phục vụ `/rfqs/...` và `/ttms/:id/document`); Excel: `quote-excel.ts`; PDF: `document-pdf.ts` (dùng `fontDir` từ `pr/approval-sheet.ts`).
- Test thật: backend 393/393, Flutter 86/86. **Chưa chạy E2E trình duyệt.** Migration kế tiếp còn trống: 058. Việc kế tiếp: E2E trình duyệt MN-2 › MN-4 (D-33), rồi MN-5.

## Cập nhật 01/12 (đêm): Tái cấu trúc Menu, Phase MN-4a (nhánh `feature/menu-mn4-rfx`, PR xếp chồng trên MN-3)

- RFx: loại RFI, RFx độc lập (pr_id NULL, phạm vi `rfqAccessCond` trong `backend/src/modules/rfq/access.ts`), liên kết PR sau. Phương pháp / trọng số khoá sau khi phát hành.
- Phiên bản báo giá (`rfq_quotes.revision`, `is_current`, `supersedes_id`); so sánh chỉ dùng phiên bản hiện hành. Đánh giá TCO / trọng số, Savings / Cost Avoidance, Financial Dictionary là hàm thuần trong `backend/src/modules/rfq/evaluation.ts` (BigInt). Savings không lưu, tính từ `rfq_quotes` khi đọc.
- Menu `M04_RFI` (`/rfqs?kind=RFI`) và `M05_SAVINGS` (`/savings`, quyền `rfq.read`) đã AVAILABLE.
- Test thật: backend 378/378, Flutter 81/81. **Chưa chạy E2E trình duyệt.** Migration kế tiếp còn trống: 057. Việc kế tiếp: MN-4b (template RFx/TTMS, import báo giá Excel, NCC đủ điều kiện theo ngành hàng, price benchmark) rồi MN-5.

## Cập nhật 01/12 (tối): Tái cấu trúc Menu, Phase MN-3 (nhánh `feature/menu-mn3-pr`, PR xếp chồng trên PR #11)

- Sổ TTNS (`ttns_records`, `/ttns`): 1 TTNS ↔ nhiều PR gốc, trần số tiền duyệt (PR con không cộng thêm), người duyệt ngân sách tách khỏi người chấp nhận hồ sơ / phân công (SoD). Migration 055 chuyển `ttns_ref` cũ thành TTNS.
- PR: Số PR, Budget ID, đơn vị thụ hưởng, Technical Owner, đầu mối; line OEM / hãng / model / SKU / license / bảo hành. PR con: tiêu chí tách, `CHILD_INHERITED` (khoá ở PR con, lan xuống khi sửa PR gốc), tiến độ PR gốc tự tính (`rollupParentProgress`).
- Submenu `M03_INCOMPLETE` (`/prs?pending=any`), `M03_PARTIAL` (`/prs?partial=true`), `M03_TTNS` (`/ttns`) đã AVAILABLE.
- Test thật: backend 369/369, Flutter 76/76. **Chưa chạy E2E trình duyệt.** Migration kế tiếp còn trống: 056. Việc kế tiếp: MN-4 (RFx / Savings).

## Cập nhật 01/12: Tái cấu trúc Menu, Phase MN-2 (nhánh `feature/menu-mn2-budget`, PR #11)

- MN-2a: Ngân sách gốc (`/budgets`, quyền `budget.manage`), gói gắn ngân sách gốc có trần phân bổ, chi tiết hạng mục gói (migration 053).
- MN-2b: Excel Template 8 sheet + Import chuẩn / thông minh (rule-based) + Mapping Profile + đối chiếu tổng (migration 054, API `/plan-imports`, màn hình `/plan-import`). Bộ đọc / ghi XLSX tự viết (`backend/src/core/xlsx.ts`), không thêm thư viện ngoài.
- Test thật: backend 347/347, Flutter 66/66. **Chưa chạy E2E trình duyệt** cho MN-2. AI gợi ý mapping chờ duyệt AI provider (menu "AI Intelligent Import" vẫn PLANNED).
- Migration kế tiếp còn trống: 055. Việc kế tiếp: MN-3 (nâng cấp PR: TTNS ↔ nhiều PR, trường §12, PR con kế thừa).

## Cập nhật 28/11 (~12:40 UTC): Tái cấu trúc Menu, Phase MN-1 (nhánh `feature/menu-restructure`)

- Đặc tả Menu Restructuring 56 mục của Calvin: mã REQ-MN-002…055 = §2…§55, R-080…R-133, AT-MN-01…35 (thống nhất với thread PMO). Gap Analysis + Menu Catalogue + Master Execution Plan (Phase MN-1…MN-8, Critical Path MN-2 › MN-3 › MN-4 › MN-5): `docs/14-menu-restructure-gap-analysis.md`.
- Đã làm (Phase MN-1, có test chạy thật): menu động `nav_menus` (8 menu bắt buộc khoá vị trí; Admin đổi tên / icon / quyền / ẩn hiện / thứ tự menu 9+), sidebar Flutter dựng từ API, màn hình Cấu hình Menu và Cơ cấu tổ chức động (loại đơn vị do Admin tạo, cây nhiều cấp, di chuyển chặn vòng, ngày hiệu lực, lịch sử). Backend 244/244, Flutter 29/29, E2E `e2e/menu-restructure.mjs` 13/13.
- Quy ước mới: **mỗi màn hình mới phải có dòng `nav_menus`** (migration dải 050–069) và route trong `frontend/lib/main.dart`; test `every available menu route is a known application route` sẽ báo nếu thiếu. Mục chưa xong để `availability = 'PLANNED'` (bị ẩn với người dùng) rồi chuyển AVAILABLE khi xong.
- Việc kế tiếp: Phase MN-2 (Budget Master có phiên bản, Package kế hoạch + Line Items, Excel Template 8 sheet, Import chuẩn / không chuẩn, Reconcile). Menu 06 Gói mua sắm đang PLANNED (ẩn) tới Phase MN-5.
- Phối hợp: thread Core đang sửa thanh toán / nghiệm thu trên `main`; trước khi đụng Contract / Payment (Phase MN-5) phải nhắn thread Core. Dynamic Fields theo mảng (MN-2) dùng Custom Field của PR #3 khi merge.

## Trạng thái

v0.2 đang phát triển, mức **Development In Progress** (chưa Release Candidate). Backend 206/206 test; Flutter 17/17 test, analyze sạch, build web thành công; màn hình Kế hoạch / TTMS / Hợp đồng / Gói mua sắm đã xem trên trình duyệt (chỉ đọc) với 3 vai trò.

## Việc kế tiếp (theo thứ tự)

1. WP-A: test trình duyệt luồng ghi (lập TTMS theo gói, tạo hợp đồng, thanh toán, bật/tắt gói) + CSV, lọc, builder, tối, hẹp.
2. WP-B: Vendor (UI + test), RFQ, tài liệu, nghiệm thu (đã xong: bàn giao, tạm dừng SLA), matrix, cấp quyền hồ sơ, MFA (đã xong: audit, thêm/sửa/khoá người dùng).
3. WP-C RFQ/RFP; WP-D tài liệu; WP-E Docker + backup + script bộ cài; WP-F bảo mật/tải.
4. Hỏi Calvin (chưa trả lời): dashboard theo "Loại gói"; tài khoản demo SUPER_ADMIN; bắt buộc MFA cho SUPER_ADMIN.

## Cập nhật 28/11 (CR của Calvin)

- Đã làm: stamp + phiếu trình ký PDF cho PR; Approval Matrix cấu hình (mặc định 9 dải từ 28/11, xem D-14) + Maker-Checker (backend, UI, test). Còn thiếu: phiếu trình ký cho TTMS / hợp đồng, test widget cho stamp, áp dụng cấu hình tương tự cho `approval_rules` của TTMS.
- Đã làm thêm (28/11): Nhà cung cấp (thẩm định, scorecard, danh sách đen, UI); RFQ/RFP (mời NCC, báo giá, so sánh, chọn NCC Maker-Checker, TTMS từ RFQ, UI). Migration mới 010, 011, 012: Docker E2E chưa chạy lại.
- Việc kế tiếp: WP-D tài liệu (watermark, redaction, link hạn, quét mã độc) và giao hàng / nghiệm thu; MFA UI, cấp quyền hồ sơ; Docker E2E với migration 003–012; backup/restore; hiệu năng / bảo mật.
- Calvin đã cài Git trên máy Windows; đang chờ Calvin tạo repo GitHub để đẩy mã và để thread khác build bộ cài.

## Cập nhật 28/11 (buổi chiều, sau khi Calvin yêu cầu tiếp tục tất cả)

- Mã đã ở `github.com/calvintrantx/vietbank-procurement-360` (nhánh `main`); CI xanh. Draft PR #1 (bộ cài Windows, từ thread build) đang chờ duyệt. Release workflow chưa chạy: cần `API_BASE_URL` thật và (nếu ký) secrets.
- Đã làm: kho tài liệu (quét mã độc, watermark PDF, link chia sẻ hết hạn, UI), giao hàng và nghiệm thu (API, UI, Maker-Checker), MFA UI + tắt + đặt lại, Docker E2E thật (tìm và sửa lỗi triển khai I-016). Migration mới 013, 014. Quyền mới: 62 quyền.
- Docker chạy được trong môi trường cloud này: `nohup dockerd &`; build ảnh sau proxy: `docker build --network host --build-arg HTTPS_PROXY=$HTTPS_PROXY --secret id=corp_ca,src=/root/.ccr/ca-bundle.crt ...`; web build với `--dart-define=API_BASE_URL=/api/v1`; `docker compose --env-file deploy/.env up -d --no-build`.
- Chưa làm (theo thứ tự ưu tiên): chặn yêu cầu thanh toán khi mốc chưa nghiệm thu; áp ma trận cấu hình vào `approval_rules` của TTMS; phiếu trình ký / stamp cho TTMS và hợp đồng; cấp quyền hồ sơ trên UI; quản trị thông báo trên UI; vendor portal, thương lượng nhiều vòng, đính kèm báo giá; redaction PDF, OCR; test trình duyệt các luồng ghi; backup / restore, update / rollback, hiệu năng / tải, ZAP; USER_MANUAL / ADMIN manual cập nhật; ClamAV thật.
- Cần Calvin: `API_BASE_URL` (khi có máy chủ), tạo keystore Android (miễn phí, xem INSTALLATION_GUIDE), chuẩn bị iPhone thử bản web khi UAT, Mac và Apple Developer (99 USD/năm) khi làm app iOS thật sau UAT, chứng chỉ ký Windows (tuỳ chọn), SMTP / hộp thư, trả lời câu hỏi dashboard theo Loại gói, tài khoản demo SUPER_ADMIN, MFA bắt buộc cho SUPER_ADMIN. Đã chốt 28/11: logo chữ VB, 9 dải hạn mức, stamp + phiếu ký tay không cần Pháp chế.

## Lệnh môi trường cục bộ

```bash
# Postgres (dừng định kỳ): 
su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pgdata -l /tmp/pg.log start"
# Seed DB phát triển
cd backend && DATABASE_URL=postgres://vbp:devpass_local_only@localhost:5432/vbp_ui \
  SEED_DEMO_PASSWORD='Demo@Vbp360!2026' JWT_SECRET=<>=32 ký tự> npx tsx src/db/seed-cli.ts --demo
# API cổng 8099 (PORT=8099 LOGIN_RATE_LIMIT_PER_MIN=1000 CORS_ORIGINS=http://localhost:8098), rồi: npx tsx src/server.ts
# Web: /opt/sdk/flutter/bin/flutter build web --release --no-web-resources-cdn --dart-define=API_BASE_URL=http://localhost:8099/api/v1
#      python3 -m http.server 8098 trong frontend/build/web
# E2E MN-2 › MN-4 (cần API + web ở trên, DB đã seed demo; mỗi lượt dùng mã riêng nên chạy lại được):
cd backend && npx tsx ../e2e/planning-pr-mn23.mjs && npx tsx ../e2e/sourcing-mn4.mjs && npx tsx ../e2e/packages-mn5a.mjs && npx tsx ../e2e/contracts-cashflow-mn5b.mjs && npx tsx ../e2e/vendors-documents-mn6.mjs && npx tsx ../e2e/vendors-governance-mn6b.mjs && npx tsx ../e2e/dashboards-mn7.mjs && npx tsx ../e2e/acceptance-mn8.mjs   # MN-5b … MN-7 cần E2E_DATABASE_URL (mặc định vbp_e2e) để chuẩn bị dữ liệu; SHOT_DIR=... để đổi nơi lưu ảnh
```
# Bộ cài LAN (MN-8): deploy/lan/build-bundle.sh › giải nén › ./install.sh --seed-admin, rồi
#   LAN_URL=http://<IP-LAN>:8088 ADMIN_PASSWORD='<mk ban đầu>' NEW_PASSWORD='<mk mới>' node e2e/lan-smoke.mjs   (cần admin mới cài, chưa đổi mật khẩu)
Flutter: `/opt/sdk/flutter/bin/flutter`. Dữ liệu demo: mật khẩu `Demo@Vbp360!2026` (chỉ dev/test).

## Bẫy đã gặp

- `seedReference` chỉ cấp quyền mới cho vai trò hiện có: DB cũ phải được cấp quyền thủ công/migration khi nâng cấp.
- i18n: thêm khoá vào cả `vi` và `en`; test kiểm tra khớp.
- Migration đã phát hành không được sửa (checksum).
- Testing Flutter: không dùng hai `pumpScreen` liên tiếp trong cùng test mà không reset cây widget.

## Git

Thư mục chưa là repo Git ban đầu; đã khởi tạo repo cục bộ để làm checkpoint (xem commit đầu). Chưa có remote.
