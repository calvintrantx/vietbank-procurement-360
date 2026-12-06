# 14. Tái cấu trúc Menu & Đặc tả chức năng chi tiết: Gap Analysis, Menu Catalogue, Master Execution Plan

> Nguồn yêu cầu: "MASTER MENU RESTRUCTURING & DETAILED FUNCTIONAL SPECIFICATION" của Calvin (28/11/2026, 56 mục).
> Mã yêu cầu thống nhất với thread PMO: **REQ-MN-0NN = mục §NN** của đặc tả (REQ-MN-002 … REQ-MN-055), tương ứng **R-080 … R-133** trong `REQUIREMENTS_MATRIX.csv` (R-080 = §2, +1 cho mỗi mục). Kiểm thử nghiệm thu §55: **AT-MN-01 … AT-MN-35** theo đúng thứ tự trong đặc tả.
> Nhánh: `feature/menu-restructure`. Migration dải **050–069**.
> Cập nhật: 28/11/2026, sau Phase MN-1.

## 0. Cách đọc trạng thái

| Trạng thái | Nghĩa |
|---|---|
| **Done (tested)** | Có Frontend + Backend + DB, đã có test tự động chạy thật và đạt trên nhánh này |
| **Partial** | Đã có một phần trên `main` (thường là backend và một phần UI); thiếu trường / luồng mà đặc tả yêu cầu |
| **Not started** | Chưa có code |
| **Test Status** | `Passed (n)` = đã chạy, n test liên quan đạt; `Existing` = có test cũ trên main cho phần đã có, chưa có test cho phần mới; `None` = chưa có test |

Không mục nào được ghi "Verified" cho tới khi có UAT với Phòng Mua sắm.

## 1. Menu Catalogue (cấu trúc đã triển khai trong `nav_menus`)

8 menu đầu theo thứ tự bắt buộc, **khoá vị trí**, không ẩn được, Administrator được đổi tên vi/en và icon. Menu 9+ do Claude sắp xếp theo chuỗi nghiệp vụ; Administrator đổi thứ tự / ẩn / đổi tên / đổi quyền được.

| # | Mã | Menu | Route hiện tại | Quyền thấy menu | Trạng thái | Ghi chú hợp nhất |
|:-:|---|---|---|---|---|---|
| 1 | M01_OVERVIEW | Tổng quan – Overview | `/dashboard` | dashboard.read | Có (dashboard theo vai trò); cần tổ chức lại theo §3 | |
| 2 | M02_BUDGET | Ngân sách / Kế hoạch | `/plans` | plan.read | Có (kế hoạch năm); thiếu nhiều submenu | Submenu "Cơ cấu tổ chức" (mới) |
| 3 | M03_PR | YCMS – TTNS/PR | `/prs` | pr.read | Có; 8 submenu lọc thật | Submenu "PR chính", "PR con" (mới, lọc `root_only` / `children_only`) |
| 4 | M04_RFX | Báo giá RFx – RFI/RFP/RFQ | `/rfqs` | rfq.read | Có RFQ/RFP; thiếu RFI, RFx độc lập | |
| 5 | M05_TTMS | TTMS – PO | `/ttms` | ttms.read | Có | |
| 6 | M06_PACKAGE | Gói mua sắm | `/procurement-packages` | package.read \| master.read | **AVAILABLE** từ MN-5a (migration 058): 10 submenu lọc sẵn + Loại gói; Tổng quan gói AVAILABLE từ MN-5b (migration 059); Package Dashboard AVAILABLE từ MN-7 (migration 062, `/package-dashboard`, quyền package.read) | Đủ 8 menu bắt buộc hiển thị đúng thứ tự |
| 7 | M07_CONTRACT | Hợp đồng & Thanh toán | `/contracts` | contract.read | Có | |
| 8 | M08_VENDOR | Nhà cung cấp | `/vendors` | vendor.read | Có | |
| 9 | M09_DELIVERY | Giao hàng & Nghiệm thu | `/contracts` | delivery.read | Có (panel trong chi tiết hợp đồng) | Chưa có màn hình danh sách riêng |
| 10 | M10_WORK | Công việc, SLA & Milestone | `/tasks` | task.read | Có | **Hợp nhất** đề xuất 10 + 11 (SLA/Milestone hiện nằm trong hồ sơ PR) |
| 11 | M11_PEOPLE | Nhân sự & Workload | `/assignments` | pr.assign | Có | |
| 12 | M12_KPI | KPI & Performance | `/kpi` | kpi.read | Có | |
| 13 | M13_DOCUMENTS | Quản lý tài liệu | `/documents` | pr.read | AVAILABLE (MN-6) | Kho tài liệu tập trung theo phạm vi hồ sơ gốc |
| 14 | M14_INBOX | Thông báo & Phê duyệt | `/notifications` | (mọi người) | Có thông báo; "hộp phê duyệt" tập trung chưa có | |
| 15 | M15_AI | AI Copilot – Quản trị | `/ai-admin` | ai.admin \| ai.monitor \| ai.kb_manage | Có (migration 051, sau khi PR #2 merge) | Khung chat Copilot là nút nổi trên mọi màn hình (quyền `ai.use`); menu chỉ dẫn vào màn hình quản trị |
| 16 | M16_REPORTS | Báo cáo & Dashboard | `/analytics` | dashboard.read | Có | |
| 17 | M17_ADMIN | Quản trị hệ thống | (nhóm) | theo submenu | Có: Người dùng, **Cấu hình Menu**, **Cơ cấu tổ chức**, Loại gói, Nhật ký kiểm toán | Nhóm chỉ hiện khi người dùng thấy ít nhất 1 submenu |
| 18 | M18_ABOUT | Giới thiệu | `/about` | (mọi người) | Có ("Designed by Calvin Tran") | |

Toàn bộ 64 mục (18 menu + 46 submenu) với route, quyền, trạng thái AVAILABLE/PLANNED và Phase dự kiến: xem `backend/migrations/050_navigation_org_structure.sql` hoặc màn hình **Quản trị hệ thống › Cấu hình Menu**. Mục PLANNED **không bao giờ** hiện với người dùng cuối (không có giao diện minh hoạ suông).

## 2. Bảng Gap Analysis (theo §54)

Cột: Menu | Submenu | Module | Feature | Data Field | Current Status | Required Change | Dependency | Acceptance Criteria | Test Status.

### 2.1. Khung chung, Menu 01 Tổng quan

| REQ | Menu | Submenu | Module | Feature | Data Field (chính) | Current Status | Required Change | Dependency | Acceptance Criteria | Test Status |
|---|---|---|---|---|---|---|---|---|---|---|
| REQ-MN-002 | Tất cả | Tất cả | navigation | 8 menu bắt buộc + menu 9+ theo nghiệp vụ; Admin cấu hình tên/icon/thứ tự/quyền/Show-Hide | nav_menus: code, parent_code, label_vi/en, icon, route, permission, sort_order, is_visible, is_locked, availability, version | **Done (tested)** Phase MN-1 | Thêm quyền theo vai trò (danh sách role) nếu Calvin cần ngoài quyền | Không | AT-MN-01: 8 menu đúng thứ tự, khoá; người dùng chỉ thấy menu có quyền; mục PLANNED ẩn | Passed (8 API + 5 Flutter) |
| REQ-MN-003 | 01 | Dashboard tổng quan | dashboard, analytics | Dashboard theo trình tự Ngân sách → PR → RFx → TTMS → Gói → HĐ → Nghiệm thu → Thanh toán → Hiệu quả | — | Partial: dashboard theo vai trò + 34 template + 17 dataset | Sắp xếp lại widget theo trình tự; thêm KPI card còn thiếu | REQ-MN-006…010, 051 | Dashboard hiển thị đủ 9 khối theo thứ tự | Existing |
| REQ-MN-003 §3.1 | 01 | — | analytics | Global Filters (26 bộ lọc kết hợp) | năm TC, kỳ, Khối/TT/Phòng…, CAPEX/OPEX, Vendor, PIC, Currency… | Partial: bộ lọc theo dataset (đơn vị, thời gian, mảng) | Bộ lọc chung áp cho mọi widget, dùng cây tổ chức động | REQ-MN-005 (xong), 006 | Chọn nhiều điều kiện, mọi widget cập nhật | None |
| REQ-MN-003 §3.2 | 01 | — | plans, finance | Budget Overview 19 chỉ số | đăng ký, duyệt, điều chỉnh, bổ sung, dự phòng (đã/chưa dùng), đã có PR, cam kết, khả dụng, đã TT, dự báo | Partial: approved/allocated/committed/paid/remaining (finance engine) | Thêm original/revised/additional/contingency, forecast | REQ-MN-006, 051 | Số liệu đối chiếu được với giao dịch nguồn, không cộng trùng | Existing (finance unit) |
| REQ-MN-003 §3.3 | 01 | — | pr | PR Overview 23 chỉ số, PR chính/con, Aging, Bottleneck | — | Partial: đếm theo trạng thái, quá hạn | Thêm đếm PR chính/con/độc lập, chưa đủ hồ sơ, chờ phân công, hoàn thành một phần | REQ-MN-012, 013 | Không cộng trùng ngân sách PR chính + con | None |
| REQ-MN-003 §3.4 | 01 | — | ttms | TTMS/PO Overview, Savings vs Cost Avoidance | — | Partial | Thêm savings / cost avoidance theo Dictionary | REQ-MN-026, 051 | Không coi ngân sách chưa dùng là tiết giảm | None |
| REQ-MN-003 §3.5–3.7 | 01 | — | packages, contracts, payments | Package / Contract / Payment Overview, cảnh báo 30/60/90/180, Cash Flow | — | Partial (HĐ, thanh toán cơ bản, dòng tiền MN-5b); Gói: **Done (MN-7)** Package Dashboard dataset `package` 10 widget | Còn: cảnh báo 30/60/90/180 trên dashboard tổng quan | REQ-MN-031, 036, 038–040 | Đủ chỉ số; drill-down đến chứng từ | None |
| REQ-MN-003 §3.8 | 01 | — | kpi, sla | Procurement Performance (lead time, SLA, savings, OTD…) | — | Partial (KPI engine, SLA) | Bổ sung chỉ số còn thiếu vào dataset | REQ-MN-051 | — | Existing |
| REQ-MN-003 §3.9 | 01 | Dashboard tuỳ chỉnh | analytics | Show/Hide, kéo thả, resize, saved views, nhiều loại biểu đồ | dashboards.layout | **Verified (MN-7)**: kéo-thả sắp xếp, đổi rộng / cao, ẩn / hiện (widget ẩn không truy vấn), saved views; E2E `e2e/dashboards-mn7.mjs` 18/18 | Còn: cross-filter, period comparison | — | AT-MN-28, 29 | Existing (analytics) |

### 2.2. Menu 02 Ngân sách / Kế hoạch

| REQ | Menu | Submenu | Module | Feature | Data Field (chính) | Current Status | Required Change | Dependency | Acceptance Criteria | Test Status |
|---|---|---|---|---|---|---|---|---|---|---|
| REQ-MN-004 | 02 | 17 submenu | navigation, plans | Cấu trúc submenu | — | Partial: 2 submenu AVAILABLE (Kế hoạch năm, Cơ cấu tổ chức), 8 PLANNED | Mở dần theo Phase MN-2 | REQ-MN-006…010 | Submenu chỉ mở khi có màn hình thật | Passed (route check) |
| REQ-MN-005 | 02 / 17 | Cơ cấu tổ chức | org | Cơ cấu tổ chức động: loại đơn vị Admin tạo, nhiều cấp, đổi tên, di chuyển, ngừng, ngày hiệu lực, lịch sử | org_unit_types; departments + effective_from/to, version; org_unit_history | **Done (tested)** Phase MN-1 | Phân biệt Budget Owner / Requesting / Beneficiary / Project Owner / PIC ở các hồ sơ (Phase MN-2/3); tái dựng cây quá khứ đầy đủ (hiện `as_of` lọc đơn vị có hiệu lực, cha theo hiện tại) | Không | AT-MN-02: tạo cây 4 cấp, đổi tên, di chuyển (chặn vòng), ngừng (chặn khi còn con / người dùng), lịch sử có ngày hiệu lực | Passed (4 API + 1 Flutter) |
| REQ-MN-006 | 02 | Ngân sách gốc (Budget Master) | budgets | Budget Master | Budget ID, năm, Owner / Beneficiary Unit, Cost Center, Funding Source, Original / Approved (hiện hành), Contingency, Allocated / Pending / Available / Committed / Paid | **Partial (MN-2a, đã test)**: bảng `budgets`, `budget_revisions`, màn hình `/budgets`, trần phân bổ khi duyệt gói, điều chỉnh có duyệt | Còn thiếu: phân biệt Requested / Additional theo dòng thời gian, FX ngân sách ngoại tệ (hiện VND), Requesting Unit riêng | REQ-MN-005 | Tạo / điều chỉnh có phiên bản; khả dụng = duyệt − dự phòng − đã phân bổ | Passed (4 API + 2 Flutter) |
| REQ-MN-007 | 02 | Danh mục gói | plans | Procurement Plan & Package | Package ID, Budget ID, Business Justification, các ngày kế hoạch… | **Partial (MN-2a, đã test)**: `plan_items` đóng vai trò gói kế hoạch, gắn ngân sách gốc qua `budget_id`; gói có ngân sách tổng trước khi có BOM | Còn thiếu: Go-live, các trường kế hoạch bổ sung của đặc tả | REQ-MN-006 | Gói có ngân sách tổng khi chưa có BOM; không vượt trần ngân sách gốc | Passed (4 API) |
| REQ-MN-008 | 02 | Chi tiết hạng mục | plans | Line Items + Dynamic Fields | brand, model, SKU, spec, UoM, qty, đơn giá, chiết khấu, VAT, thành tiền | **Partial (MN-2a, đã test)**: bảng `plan_item_lines`, mục Chi tiết hạng mục trong hộp thoại gói; tổng chi tiết không cộng vào ngân sách | Còn thiếu: OEM, báo giá tham chiếu, FX theo dòng, contingency theo dòng, Dynamic Fields (Admin Studio) cho dòng | REQ-MN-007 | AT-MN-06 (phần bóc tách dòng) | Passed (1 API + 1 Flutter) |
| REQ-MN-009 | 02 | Excel Template & Import, AI Import | import | Template `Vietbank_Annual_Procurement_Planning_Template.xlsx` 8 sheet; Import chuẩn & không chuẩn (Upload → … → Reconcile); Mapping Profile | import_batches, import_mapping_profiles, import_rows (source sheet/cell) | **Partial (MN-2b, 01/12)**: mẫu 8 sheet, Import chuẩn + thông minh rule-based, Mapping Profile, Review, đối chiếu tổng, lưu file nguồn và ô nguồn | Còn: AI gợi ý mapping (chờ duyệt AI provider), Template do Admin tự thiết kế cột | REQ-MN-006…008; AI provider (PR #2, chưa duyệt) | AT-MN-04, 05: tổng trước/sau khớp, lưu nguồn từng ô | Passed (test API plan-import 5/5) |
| REQ-MN-010 | 02 | Plan vs Actual, Forecast, báo cáo | plans, analytics | Sort/Filter/Group/Pivot/Drill-down đa chiều | — | Partial: báo cáo theo đơn vị, plan_payment_schedule | Pivot đa chiều theo cây tổ chức động | REQ-MN-005, 006 | AT-MN-07 | Existing |

### 2.3. Menu 03 YCMS – TTNS/PR

| REQ | Menu | Submenu | Module | Feature | Data Field (chính) | Current Status | Required Change | Dependency | Acceptance Criteria | Test Status |
|---|---|---|---|---|---|---|---|---|---|---|
| REQ-MN-011 | 03 | 14 submenu | navigation, pr | Submenu theo trạng thái | — | **11 submenu AVAILABLE** (thêm "Chưa đủ hồ sơ / chờ phân công" `pending=any`, "Hoàn thành một phần" `partial=true`, "Sổ TTNS" `/ttns` ở MN-3) | — | REQ-MN-012 H | Mỗi submenu là bộ lọc thật trên API | Passed (API + widget test, MN-3) |
| REQ-MN-012 A–H | 03 | — | pr, ttns | Hồ sơ TTNS/PR 8 nhóm trường | Số TTNS ≠ Số PR ≠ Internal ID; Budget/Plan/Package/Project ID; Confidentiality; các vai trò đơn vị; 15 mốc ngày; người duyệt ngân sách ≠ người chấp nhận hồ sơ ≠ người phân công; chi tiết hàng hoá; checklist hồ sơ | **Partial (MN-3)**: sổ TTNS `ttns_records` (1 TTNS ↔ nhiều PR gốc, trần số tiền duyệt, các ngày lập / trình / đơn vị duyệt / duyệt, người duyệt ngân sách), Số PR riêng, Budget ID, đơn vị thụ hưởng, Technical Owner, đầu mối liên hệ; line có OEM / hãng / model / SKU / license / bảo hành / hỗ trợ / yêu cầu giao hàng, nghiệm thu; SoD người duyệt ngân sách TTNS không chấp nhận hồ sơ / phân công | Còn: Plan ID / Package ID trên PR (chờ entity Package ở MN-5); E2E trình duyệt | REQ-MN-005, 006 | AT-MN-08 | Passed (API test `ttns-pr.test.ts`) |
| REQ-MN-013 | 03 | PR chính / PR con | pr | Parent/Child: tách theo nhiều tiêu chí, kế thừa vs riêng, không vượt phạm vi, tiến độ PR chính tự cập nhật | parent_id, source_line_id, split_criteria | **Partial (MN-3)**: tiêu chí tách (dòng hàng, ngành hàng, NCC, đợt giao, đơn vị sử dụng, loại gói, khác); danh sách trường kế thừa `CHILD_INHERITED` khoá ở PR con, sửa ở PR gốc thì lan xuống; dòng PR con theo dòng PR gốc; tiến độ PR gốc tự tính (bình quân theo ngân sách) sau mỗi lần PR con đổi tiến độ / trạng thái / ngân sách | Còn: tách PR con theo tiêu chí không phải dòng hàng vẫn chọn dòng thủ công; E2E trình duyệt | — | AT-MN-09; AT-MN-31 | Passed (API test) |

### 2.4. Menu 04 RFx, Menu 05 TTMS/PO

| REQ | Menu | Submenu | Module | Feature | Data Field (chính) | Current Status | Required Change | Dependency | Acceptance Criteria | Test Status |
|---|---|---|---|---|---|---|---|---|---|---|
| REQ-MN-014 | 04 | 14 submenu | rfq | Submenu RFx | — | **2 AVAILABLE** (thêm "RFI & khảo sát thị trường độc lập" `/rfqs?kind=RFI` ở MN-4a), 2 PLANNED | Template, import báo giá (MN-4b) | REQ-MN-015…021 | — | Passed (route check) |
| REQ-MN-015 | 04 | RFI / khảo sát | rfq | RFx từ PR và RFx độc lập (không cần PR), liên kết PR sau | rfqs.pr_id nullable, purpose | **Done (MN-4a)**: loại RFI, RFx độc lập (pr_id NULL, đơn vị sở hữu, phạm vi xem riêng, độ mật), liên kết PR sau (`link-pr`) | E2E trình duyệt | — | AT-MN-10, 11 | Passed (API `rfx-mn4.test.ts`, `rfq.test.ts`) |
| REQ-MN-016–017 | 04 | — | rfq | RFx Master & Item | version, deadlines, criteria, confidentiality; OEM/SKU/compliance | **Partial (MN-4a)**: hạn làm rõ, phương pháp + trọng số đánh giá (khoá sau phát hành), độ mật, version; hạng mục có thông số / OEM / hãng / model / SKU / tuân thủ | Tiêu chí đánh giá nhiều dòng (hiện 2 nhóm KT / TM); không gửi ngân sách nội bộ cho Vendor (chưa có cổng Vendor, email không chứa ngân sách) | — | — | Passed (API) |
| REQ-MN-018 | 04 | Vendor Invitation | rfq, vendors | Mời Vendor đủ điều kiện theo Category; ẩn danh đối thủ; gửi email từ mailbox Vietbank | vendor_categories | **Done (MN-4b)**: NCC được duyệt ngành hàng (kể cả ngành cha), mời ngoại lệ có lý do + audit, thư mời PDF riêng từng NCC | Gửi email từ mailbox thật | Mailbox thật (Calvin) | AT-MN-12 | Passed (API `rfx-mn4b.test.ts`) |
| REQ-MN-019 | 04 | RFx Templates | templates | Template Word/Excel/PDF/Email | config DOCUMENT_TEMPLATE | **Partial (MN-4b)**: mẫu thư mời (Studio, placeholder danh sách trắng, PDF), mẫu báo giá Excel | Word / email template | Admin Studio (PR #3) | — | Passed (unit + API) |
| REQ-MN-020 | 04 | Quotation Tracking | rfq | Báo giá nhiều phiên bản, import Excel/PDF | quotation version, validity… | **Partial (MN-4a)**: phiên bản INITIAL / REVISED / NEGOTIATED, chỉ một phiên bản hiện hành, lịch sử, số / ngày báo giá NCC, chi phí khác (TCO) | Import báo giá Excel / PDF (MN-4b) | — | AT-MN-13 | Passed (API) |
| REQ-MN-021 | 04 | Comparison & Evaluation | rfq | So sánh nhiều tiêu chí, trọng số, AI không chọn Vendor | — | **Done (MN-4a)**: TCO, điểm thương mại, điểm kỹ thuật theo NCC, điểm tổng có trọng số, NCC đề xuất; chọn NCC khác đề xuất phải ghi lý do; AI không tham gia chọn | Price benchmark (MN-4b) | — | AT-MN-14 | Passed (unit + API) |
| REQ-MN-022 | 05 | 14 submenu | ttms | Submenu | — | 1 AVAILABLE, 2 PLANNED | — | — | — | Passed (route check) |
| REQ-MN-023–025 | 05 | — | ttms, contracts | Quan hệ nhiều-nhiều PR ↔ TTMS/PO, 1 PR nhiều TTMS/PO, truy xuất line → PR line → ngân sách. **Calvin chốt 28/11: TTMS và PO là một thực thể (không tách)** | ttms_lines.pr_line_id; contract_lines.ttms_line_id | Partial: TTMS gộp line nhiều PR; một PR tách được sang nhiều TTMS; HĐ từ line TTMS | Hiển thị số lượng đã mua / còn lại theo PR line; chặn mua vượt số lượng. Không tạo thực thể PO riêng | — | AT-MN-15, 16 | Existing (ttms-contract) |
| REQ-MN-026 | 05 | Savings & Cost Analysis | finance | Savings / Cost Avoidance chuẩn hoá | initial quote, negotiated, approved, actual, contingency | **Partial (MN-4a)**: Negotiated savings và Cost avoidance tách riêng, không âm, cùng phạm vi (hạng mục RFx cố định); Budget variance không tính là savings; tổng theo tiền tệ; màn hình `/savings` + Financial Calculation Dictionary | Approved / actual (khi có TTMS = PO và thanh toán, MN-5), contingency | REQ-MN-051 | AT-MN-32 | Passed (unit + API) |
| REQ-MN-027 | 05 | Approval History | ttms | Ngày + người duyệt từng cấp, HĐQLMS từng thành viên | ttms_approvals | Partial: nội bộ + HĐQLMS 5 ghế, D-13…D-15 | Bổ sung các mốc ngày còn thiếu | — | AT-MN-17 | Existing |
| REQ-MN-028 | 05 | TTMS Templates | ttms | Sinh Word/PDF, khoá phiên bản | doc_version, locked_at | **Partial (MN-4b)**: khoá nội dung; PDF TTMS theo mẫu Studio (phạm vi TTMS) hoặc mẫu mặc định, có audit | Template Word, watermark | REQ-MN-019 | — | Passed (API) |

### 2.5. Menu 06 Gói mua sắm, Menu 07 Hợp đồng & Thanh toán, Menu 08 Nhà cung cấp

| REQ | Menu | Submenu | Module | Feature | Data Field (chính) | Current Status | Required Change | Dependency | Acceptance Criteria | Test Status |
|---|---|---|---|---|---|---|---|---|---|---|
| REQ-MN-029–034 | 06 | 12 submenu, 17 tab | packages | Gói mua sắm là đối tượng tổng hợp, liên kết hồ sơ nguồn, không nhập lại; Tree/Kanban/Gantt; kiểm soát tài chính | procurement_packages + bảng liên kết (plan, PR, TTMS, HĐ) | **Partial (MN-5a)**: `procurement_packages` (~35 trường §31), liên kết gói kế hoạch / PR (mỗi kế hoạch / cây PR thuộc một gói), tài chính tự tổng hợp không cộng trùng PR chính / con và TTMS / HĐ / thanh toán, 10 submenu, danh sách + nhóm + Kanban, chi tiết 9 tab (Tổng quan, Ngân sách & kế hoạch, TTNS/PR, Hàng hoá, RFx, TTMS/PO, NCC, HĐ & thanh toán, Lịch sử) MN-5b bổ sung: tab Phê duyệt, Giao hàng & nghiệm thu, Mốc tiến độ (mốc hệ thống + mốc của gói), Công việc, Rủi ro (điểm / mức), Tài liệu, Savings của gói, dòng tiền gói, màn hình Tổng quan gói | Package Dashboard xong MN-7 (E2E 18/18). Còn: Tree / Gantt | REQ-MN-006, 013, 023, 036 | AT-MN-18, 19 | None |
| REQ-MN-035 | 07 | 24 submenu | contracts | Submenu HĐ + thanh toán | — | 1 AVAILABLE, 2 PLANNED | — | — | — | Passed (route check) |
| REQ-MN-036 | 07 | Contract Register | contracts | Hợp đồng 7 nhóm trường, loại HĐ, tự động gia hạn | auto_renewal, renewal_term, notice_period, notice_deadline… | Partial: contracts (CONTRACT/APPENDIX/PO, ngày, giá trị, owner, trạng thái) | **MN-5b xong**: auto-renewal, kỳ gia hạn, số lần tối đa, hạn báo trước gia hạn / chấm dứt (cột sinh), quyết định gia hạn, người phụ trách, lịch sử gia hạn, cảnh báo theo hạn báo trước, màn hình Gia hạn. Còn: loại HĐ cấu hình được, bảo lãnh | Thread Core | AT-MN-20, 21 | Verified (MN-5b) |
| REQ-MN-037 | 07 | — | documents | Tài liệu HĐ, preview PDF đã ký, redaction | — | Partial: kho tài liệu, watermark PDF, quyền 3 cấp. **MN-6**: màn hình Quản lý tài liệu (`/documents`, `GET /documents/library`) gom tài liệu PR / TTMS / HĐ / thanh toán theo phạm vi module gốc, chỉ metadata **MN-8**: xem trước PDF trong app (`GET /documents/:id/preview`, luôn đóng dấu người xem, nhật ký) | Còn: redaction giá | — | AT-MN-22 | Verified (MN-6 kho, MN-8 xem trước) |
| REQ-MN-038 | 07 | Payment Schedule | payments | Lịch thanh toán chi tiết, ngày đến hạn theo sự kiện | payment_milestones | Partial: milestone % / số tiền / ngày | **MN-5b xong**: loại đợt (10), căn cứ ngày đến hạn (cố định / nghiệm thu / hoá đơn / đủ hồ sơ / go-live / giao hàng) + N ngày, trạng thái Chờ sự kiện, hồ sơ yêu cầu | Thread Core | AT-MN-23 | Verified (MN-5b) |
| REQ-MN-039 | 07 | Actual Payment | payments | Thanh toán từng phần; Paid chỉ khi có bằng chứng | payments (CHECK PAID cần actual_date + ref + confirmed_by) | Partial: nhiều giao dịch / mốc; PAID cần xác nhận | **MN-5b**: giao diện bắt buộc chứng từ tải lên đề nghị trước khi Đã thanh toán (backend đã chặn), thanh toán từng phần cập nhật đã trả / còn lại. Còn: variance days | Thread Core | AT-MN-24 | Verified (MN-5b) |
| REQ-MN-040 | 07 | Cash Flow | payments, analytics | Trạng thái 14 loại, dự báo dòng tiền, Planned vs Actual | — | **MN-5b xong**: API + màn hình dòng tiền theo tháng (kế hoạch / thực tế / dự báo / chênh lệch), chưa xếp lịch, quá hạn, chờ sự kiện; lọc HĐ / NCC / gói | Forecast từ lịch thanh toán | REQ-MN-038 | AT-MN-25, 26 | Verified (MN-5b) |
| REQ-MN-041–042 | 08 | 17 submenu | vendors | Vendor Master 4 nhóm trường, nhiều contact, nhiều người ký / giấy uỷ quyền | vendor_contacts, vendor_signatories | Partial: vendors (mã, tên, MST, loại, trạng thái, 1 contact) | **MN-6 xong**: hồ sơ pháp lý / liên hệ / quan hệ, `vendor_contacts` (một đầu mối chính), `vendor_signatories` (đại diện pháp luật / uỷ quyền, hiệu lực theo ngày, hạn mức, thu hồi có lý do), người ký phía NCC trên HĐ kiểm tra hiệu lực + hạn mức, sổ người ký, danh mục `vendor_types` | — | — | Verified (MN-6) |
| REQ-MN-043 | 08 | Lịch sử quan hệ | vendors | Tự tổng hợp từ RFx, TTMS, HĐ, thanh toán | — | **MN-6 xong**: `GET /vendors/:id/history`, `/vendors/relationships`, màn hình Lịch sử quan hệ Vendor | View tổng hợp; tách "ngày giao dịch đầu tiên có bằng chứng" và "ngày do người dùng nhập" | REQ-MN-020, 023, 036 | AT-MN-27 | Verified (MN-6) |
| REQ-MN-044 | 08 | Due Diligence | vendors | Due Diligence có nguồn / ngày xác minh; AI chỉ hỗ trợ | vendor_due_diligence (source, source_ref, source_date, verification_status, verified_by, ai_assisted) | **MN-6b xong**: nguồn, số tra cứu, ngày của nguồn, cờ AI hỗ trợ; xác minh / không xác minh được bởi người khác người nhập (service + CHECK DB), xác minh cần nguồn + ngày; màn hình Due Diligence (lọc trạng thái xác minh, sắp hết hạn 30 ngày) | Đính kèm file bằng chứng DD: dùng `source_ref` (số / đường dẫn) | — | AT-MN-34 (phần DD: AI không tự xác nhận) | Verified (MN-6b) |
| REQ-MN-045 | 08 | Scorecard, trạng thái NCC | vendors, config | Scorecard cấu hình tiêu chí; 6 trạng thái NCC (Conditional / Restricted / Suspended…) | vendor_scorecard_scores, vendor_status_requests; config kind VENDOR_SCORECARD | **MN-6b xong**: bộ tiêu chí / trọng số / loại kỳ / vai trò chấm cấu hình trong Administration Studio (Maker-Checker, phiên bản), điểm lưu ảnh chụp tiêu chí + trọng số; 6 trạng thái, đổi trạng thái qua đề nghị + phê duyệt (`vendor.status_approve`, người duyệt khác người đề nghị), Restricted / Suspended / Blacklisted / Inactive chặn RFx, TTMS, HĐ mới, duyệt ngành hàng; màn hình Đánh giá & Scorecard, Đổi trạng thái NCC chờ duyệt | — | REQ-MN-041 | — | Verified (MN-6b) |

### 2.6. Yêu cầu chung (§46–§55)

| REQ | Feature | Current Status | Required Change | Dependency | Acceptance Criteria | Test Status |
|---|---|---|---|---|---|---|
| REQ-MN-046 | Standard Record Detail Page (header, related records, timeline, audit) | Partial: PR detail có tab; các module khác khác nhau | Widget chi tiết chuẩn dùng chung | — | — | None |
| REQ-MN-047 | Advanced Table (sort đa cột, group, pivot, ẩn/hiện cột, saved views, export) | Partial: sort, lọc, phân trang, xuất CSV ở báo cáo | Component bảng dùng chung | — | — | None |
| REQ-MN-048 | Dynamic Field & Form | Partial ở **PR #3** (Admin Studio: Custom Field có phiên bản, backend) | Dùng chung sau khi PR #3 merge | PR #3 | AT-MN-03 | (PR #3: Passed backend) |
| REQ-MN-049 | Master Data dùng chung | Partial: master/all; **loại đơn vị nay lấy từ DB** | Exchange rate theo ngày, UoM, contract/payment type cấu hình | — | — | Passed (master unit types) |
| REQ-MN-050 | End-to-end integrity, many-to-many line item, chống trùng | Partial: finance engine (phân bổ Hamilton, không cộng trùng) | Mở rộng cho Package và quan hệ 1 PR nhiều TTMS/PO | — | AT-MN-31, 32 | Existing (finance unit) |
| REQ-MN-051 | Financial Calculation Dictionary | Not started | Bảng `financial_metrics` + tài liệu; mọi dashboard đọc định nghĩa từ đây | — | — | None |
| REQ-MN-052 | Security & approval governance | Partial: RBAC 4 tầng, maker-checker, SoD, watermark, redaction một phần; **menu không cấp quyền dữ liệu** | Quyền Print/Download/Share/Export/Configure độc lập ở mọi module | — | AT-MN-33 | Existing (rbac) + Passed (menu) |
| REQ-MN-053 | AI & Automation | Partial ở PR #2 (retrieval-only; chưa có LLM được duyệt) | Theo Phase của thread AI | Phê duyệt nhà cung cấp AI | AT-MN-34 | (PR #2) |
| REQ-MN-054 | Gap Analysis + bộ tài liệu | Tài liệu này + cập nhật các tài liệu liên quan | Cập nhật sau mỗi Phase | — | — | — |
| REQ-MN-055 | 35 Acceptance Tests | Xem mục 3 | — | — | — | — |

## 3. Trạng thái 35 Acceptance Test (§55)

| AT | Nội dung | Trạng thái | Bằng chứng |
|---|---|---|---|
| AT-MN-01 | Menu đúng thứ tự yêu cầu | **Passed (Web)** | `backend/test/api/navigation-org.test.ts` (2 test), `frontend/test/navigation_test.dart`; E2E `e2e/menu-restructure.mjs` 13/13 (8 menu bắt buộc đúng thứ tự trên API và sidebar) |
| AT-MN-02 | Tạo và điều chỉnh cơ cấu tổ chức | **Passed (Web)** | `navigation-org.test.ts`; `navigation_test.dart`; E2E `e2e/acceptance-mn8.mjs` mục `org` 15/15: Admin tạo đơn vị, thêm đơn vị trực thuộc, đổi tên, danh sách cấp trên không cho chọn đơn vị con, API chặn vòng (ORG_CYCLE), không ngừng được đơn vị còn con, di chuyển, ngừng có lý do, lịch sử Tạo mới / Di chuyển / Ngừng |
| AT-MN-03 | Tạo Dynamic Fields | **Passed (Web)** | E2E `e2e/dynamic-form.mjs` 15/15 (bộ Custom Field Maker › Checker › Approver, hiện và nhập trong PR, trường công thức), `e2e/form-layout.mjs` 19/19 |
| AT-MN-04…07 | Excel Template, Import chuẩn/không chuẩn, bóc tách Line Item, phân tích đa chiều | 04, 05, 06: Passed (Web, `planning-pr-mn23.mjs`); 07: **Passed (Web)**: E2E `acceptance-mn8.mjs` mục `analysis` (bảng tổng hợp chéo dataset Kế hoạch: Đơn vị × CAPEX/OPEX, 2 chỉ số, lọc Năm ngân sách, đối chiếu API) | — |
| AT-MN-08, 09 | Tạo PR chính, tạo & phân bổ PR con | MN-3: Passed ở mức API (`test/api/ttns-pr.test.ts`: TTNS ↔ nhiều PR, trần TTNS, trường kế thừa, tiến độ tổng hợp) và widget test; chưa E2E trình duyệt | E2E trình duyệt |
| AT-MN-10, 11 | RFx từ PR, RFx độc lập | MN-4a: Passed ở mức API (`rfq.test.ts`, `rfx-mn4.test.ts`) + widget test; chưa E2E trình duyệt | E2E trình duyệt |
| AT-MN-12…14 | Chọn Vendor đủ điều kiện, nhiều phiên bản báo giá, so sánh | 12: Passed mức API (MN-4b, ngành hàng + ngoại lệ); 13: Passed mức API (MN-4a phiên bản, MN-4b nhập Excel); 14: Passed mức API (MN-4a) | E2E trình duyệt |
| AT-MN-15…17 | Hợp nhất PR vào TTMS, 1 PR nhiều PO, phê duyệt TTMS | **Passed (Web)** | API `ttms-contract.test.ts`; widget `screens_test.dart`; E2E `e2e/acceptance-mn8.mjs` mục `ttms` 15/15: một TTMS gộp dòng từ 2 PR (tổng 110.000.000 có VAT); TTMS thứ hai từ phần còn lại của cùng PR (mặc định 4, vượt 5 bị chặn rõ lý do); gửi duyệt › Trưởng nhóm › Trưởng phòng bị chặn khi thiếu PDF đã duyệt (hiện lý do) › người lập tải PDF › duyệt xong APPROVED, khoá. TTMS = PO (D-13) |
| AT-MN-18, 19 | Gói mua sắm dự án, truy xuất PR/PO từ gói | **Có bằng chứng** (MN-5a): API `packages.test.ts` 5/5, widget 5/5, E2E `packages-mn5a.mjs` 34/34 (`docs/test-reports/menu-mn5a.md`) | Phase MN-5a |
| AT-MN-20, 21 | Auto-renewal, Renewal Notice Deadline | **Có bằng chứng** (MN-5b): API `contract-renewal-cashflow.test.ts` test 1-2, E2E `contracts-cashflow-mn5b.mjs` (`docs/test-reports/menu-mn5b.md`) | Phase MN-5b |
| AT-MN-22 | Preview HĐ PDF đã ký | **Passed (Web)** | Chức năng mới (MN-8): `GET /documents/:id/preview` cùng quyền tải về, chỉ PDF, luôn đóng dấu người xem + thời điểm, `inline` + `no-store`, nhật ký `document.previewed`, fail closed. API `documents.test.ts` (2 test), widget `screens_test.dart`, E2E `e2e/acceptance-mn8.mjs` mục `preview` 9/9 |
| AT-MN-23…26 | Payment Schedule, thanh toán từng phần, Planned vs Actual, dòng tiền | **Có bằng chứng** (MN-5b): API test 3-5, unit `finance.test.ts`, widget `mn5b_contract_cashflow_test.dart`, E2E 40/40 | Phase MN-5b |
| AT-MN-27 | Vendor History | **Có bằng chứng** (MN-6): API `vendors-mn6.test.ts` test 6, widget `vendor_mn6_test.dart`, E2E `vendors-documents-mn6.mjs` 32/32 (`docs/test-reports/menu-mn6.md`) | Phase MN-6 |
| AT-MN-28, 29 | Dashboard Show/Hide, kéo thả | **Đạt (MN-7)**: API test `dashboards-mn7.test.ts`, widget test `dashboard_mn7_test.dart`, E2E `dashboards-mn7.mjs` 18/18 | `docs/test-reports/menu-mn7.md` |
| AT-MN-30 | Drill-down đến dữ liệu nguồn | **Passed (Web)** | E2E `e2e/acceptance-mn8.mjs` mục `analysis`: "Xem hồ sơ gốc" trả hạng mục kế hoạch theo bộ lọc, bấm mở đúng hạng mục (`/plans?open=`). Sửa: drill-down Kế hoạch / TTMS / Hợp đồng trước đây không mở được hồ sơ |
| AT-MN-31, 32 | Không tính trùng ngân sách / Savings | 31: **Passed (Web)**: E2E `e2e/packages-mn5a.mjs` (đã phân bổ = PR chính + PR khác, PR con không cộng thêm; cây PR ở gói khác bị chặn), unit `finance.test.ts`; E2E `acceptance-mn8.mjs` mục `ttms` (ngân sách kiểm từng PR, không lấy quá phần còn lại); 32: Passed (Web, `sourcing-mn4.mjs`) | — |
| AT-MN-33 | Kiểm tra phân quyền | **Passed (Web)** | menu-restructure (admin không thấy menu nghiệp vụ), packages-mn5a (404 ngoài phạm vi, ẩn số tài chính), vendors-governance-mn6b (403), dashboards-mn7 (tiền null khi không có quyền), acceptance-mn8 (TTMS khác team 404 ở API test, xem trước PDF ngoài phạm vi 404, AI che số tiền); backend rbac |
| AT-MN-34 | AI Data Governance | **Passed (Web)** | API `ai.test.ts`; E2E `e2e/acceptance-mn8.mjs` mục `ai` 10/10 với provider giả lập cục bộ (không phải mô hình thật): provider qua maker-checker; số tiền không gửi cho provider chỉ duyệt INTERNAL (thẻ "Không gửi cho AI", người dùng vẫn thấy số đúng như Dashboard); người không có quyền tài chính thấy "•••", dữ liệu gửi AI không có số tiền |
| AT-MN-35 | Windows, Web, iOS, Android | Web: **Passed** (bộ cài LAN, `e2e/lan-smoke.mjs` 15/15); Windows / Android / iOS: **Blocked** trong môi trường cloud | Cần máy Windows + Visual Studio, keystore, Apple Developer |

## 4. Master Execution Plan (Dependencies & Critical Path)

```
MN-1 Menu + Cơ cấu tổ chức (XONG)
  └─► MN-2 Budget Master + Plan Package + Line Items + Excel Template/Import ──┐
        └─► MN-3 Nâng cấp PR (TTNS↔PR, trường mở rộng, Parent/Child kế thừa) ─┤
              └─► MN-4 RFx độc lập + phiên bản báo giá + Dictionary + Savings ─┤
                    └─► MN-5 Gói mua sắm (tổng hợp) + HĐ auto-renewal + Payment Schedule/Cash Flow
                          └─► MN-6 Vendor contacts/uỷ quyền/lịch sử + kho tài liệu tập trung
                                └─► MN-7 Dashboard Tổng quan mới (global filter, kéo thả) + bảng nâng cao
                                      └─► MN-8 Regression toàn bộ, E2E, build, tài liệu
```

| Phase | Nội dung | REQ | Phụ thuộc ngoài | Ước lượng |
|---|---|---|---|---|
| MN-1 | Menu động 8+10, cấu hình Menu, cơ cấu tổ chức động | 002, 005, một phần 004/011/049 | — | **Xong** |
| MN-2 | Budget Master có phiên bản, Package kế hoạch, Line Items, Template Excel 8 sheet, Import chuẩn + không chuẩn (rule-based; AI gợi ý mapping khi có provider), Reconcile | 006–010 | Custom Field (PR #3) cho Dynamic Fields theo mảng | Lớn |
| MN-3 | TTNS ↔ nhiều PR, trường §12 còn thiếu, phân biệt kế thừa / riêng ở PR con, tự cập nhật tiến độ PR chính, submenu còn lại | 011–013 | — | **Xong mức API + UI (01/12, migration 055)**; chưa E2E |
| MN-4 | RFI + RFx độc lập, phiên bản báo giá, so sánh TCO / trọng số, Financial Calculation Dictionary, Savings / Cost Avoidance, số lượng đã mua / còn lại theo PR line (TTMS = PO) | 014–028, 051 | — | **MN-4a xong mức API + UI (01/12, migration 056)**; **MN-4b xong mức API + UI (05/12, migration 057)**: NCC theo ngành hàng, chính sách chi phí tránh được, báo giá Excel, mẫu thư mời / TTMS PDF, Price Benchmark |
| MN-5 | Thực thể Gói mua sắm + 17 tab, HĐ auto-renewal + notice deadline, Payment Schedule theo sự kiện, Cash Flow | 029–040 | Phối hợp thread Core (thanh toán / nghiệm thu) | Lớn |
| MN-6 | Vendor contacts, người ký / uỷ quyền, lịch sử quan hệ tự tổng hợp, kho tài liệu tập trung | 041–045, 037 | — | Vừa |
| MN-7 | Dashboard Tổng quan theo §3 (global filter, Show/Hide, kéo thả, resize, saved views), Advanced Table, Record Detail chuẩn | 003, 046, 047 | — | Lớn |
| MN-8 | Regression, E2E trình duyệt, build Web/Windows/Android, cập nhật toàn bộ tài liệu §54 | 054, 055 | Keystore, chứng chỉ | Vừa. **Xong 06/12** (Web qua LAN): regression 13 E2E + backend + Flutter, bộ cài LAN offline, diễn tập sao lưu / khôi phục; Windows / Android native và iOS chưa build |

**Critical Path:** MN-2 → MN-3 → MN-4 → MN-5 (dữ liệu ngân sách và liên kết line item là nền cho mọi tổng hợp phía sau). MN-6 và MN-7 có thể chạy song song một phần sau MN-4.

## 5. Quyết định thiết kế Phase MN-1

1. **Không tạo bảng đơn vị mới**: dùng lại `departments` (đã có `parent_id`, `unit_type`) để giữ liên kết với users / PR / kế hoạch; thay CHECK cứng 5 loại bằng khoá ngoại sang `org_unit_types` do Admin quản lý.
2. **8 menu bắt buộc khoá vị trí và không ẩn được** (đặc tả gọi là "thứ tự bắt buộc"). Admin vẫn đổi tên / icon. Nếu Calvin muốn cho ẩn trong một số trường hợp, chỉ cần bỏ kiểm tra `NAV_LOCKED` cho `is_visible`.
3. **Menu Gói mua sắm (06) ở trạng thái PLANNED** và bị ẩn với người dùng cho tới khi có thực thể Gói (Phase MN-5), thay vì dựng màn hình rỗng. Vì vậy người dùng hiện thấy 7 trong 8 menu bắt buộc; thứ tự vẫn đúng.
4. **Hợp nhất** đề xuất 10 "Quản lý công việc" và 11 "SLA & Milestone" thành một menu; SLA / milestone gắn với hồ sơ PR.
5. **Menu chỉ là lối vào**: quyền dữ liệu vẫn kiểm tra ở API từng module; đổi quyền hiển thị menu không mở thêm dữ liệu.
6. Quyền mới `nav.configure`, `org.manage` (ADMIN; DIRECTOR và SUPER_ADMIN theo quy tắc toàn quyền đã chốt 27/11). Migration 050 tự cấp cho DB đã có dữ liệu (không phải cấp tay như I-009).
7. `GET /org/units?as_of=` trả các đơn vị có hiệu lực tại ngày đó theo **cấp trên hiện tại**; lịch sử di chuyển xem ở `/org/units/:id/history`. Tái dựng cây quá khứ đầy đủ để ở Phase MN-7 (báo cáo theo cơ cấu tại thời điểm).
8. **TTMS và PO là một** (Calvin chốt 28/11/2026): giữ quyết định cũ "TTMS chính là PO". Menu 05 chỉ có một mục TTMS/PO; không dựng module hay bảng PO riêng. Yêu cầu "1 PR nhiều PO" thực hiện bằng nhiều TTMS lấy line từ cùng một PR.
9. **Phase MN-2a, mô hình ngân sách 3 tầng** (29/11): dùng lại `plan_items` làm Gói kế hoạch (đã có ngày kế hoạch, PIC, chuỗi tài chính PR › TTMS › HĐ › thanh toán), thêm `budgets` làm trần phía trên và `plan_item_lines` làm chi tiết phía dưới. Mỗi số tiền chỉ lưu một nơi; báo cáo không cộng gói với chi tiết. Ngân sách gốc lưu VND; ngân sách ngoại tệ để sau nếu Calvin cần.
