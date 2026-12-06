# 09. Dashboard & Báo cáo (Procurement 360)

Tài liệu này được sinh tự động từ mã nguồn (`backend/src/modules/analytics/datasets.ts`, `backend/src/db/seed-dashboards.ts`). Không sửa tay: sửa mã rồi sinh lại.

## 1. Nguyên tắc

- Không có số liệu cứng: dashboard chỉ lưu cấu hình (nguồn dữ liệu, chiều, chỉ số, bộ lọc, loại biểu đồ, vị trí). Số liệu được truy vấn trực tiếp từ PostgreSQL mỗi lần mở.
- Không vượt quyền: mỗi nguồn dữ liệu dùng lại điều kiện phạm vi của module gốc (PR, task, TTMS, hợp đồng, kế hoạch, KPI). Hồ sơ mật chỉ hiện với người có quyền. Chỉ số tiền chỉ cộng các bản ghi người xem được xem giá; nếu không được xem thì trả rỗng (không hiển thị 0).
- Không tính trùng: PR cha đã tách PR con không được đếm là đầu việc; ngân sách chỉ cộng PR gốc; dòng hàng tính theo dòng gốc; thanh toán tính đã trả ròng theo đợt.
- Truy xuất: mọi điểm dữ liệu drill-down được về danh sách hồ sơ gốc (`POST /api/v1/analytics/drill`).
- Xuất dữ liệu (CSV UTF-8, mở bằng Excel) cần quyền `report.export` và được ghi nhật ký `analytics.export`.
- Ngày làm việc tính theo lịch làm việc (`calendar.working_days`) và bảng ngày lễ, cùng quy ước với SLA / KPI (đã kiểm thử đối chiếu).

## 2. API

- `GET /api/v1/analytics/datasets`: Danh mục nguồn dữ liệu được dùng, kèm chiều / chỉ số, định nghĩa, công thức, nguồn
- `POST /api/v1/analytics/query`: Truy vấn: dataset, dimensions (có grain year/quarter/month/week/day), measures, filters, having, sort, limit (Top N), compare (so sánh 2 kỳ)
- `POST /api/v1/analytics/drill`: Danh sách hồ sơ gốc của 1 điểm dữ liệu
- `POST /api/v1/analytics/export`: Xuất CSV (quyền report.export)
- `GET / POST / PATCH / DELETE /api/v1/analytics/dashboards`: Dashboard mẫu + tự tạo (sao chép từ mẫu, chia sẻ, sửa bố cục)
- `POST /api/v1/analytics/dashboards/:id/data`: Chạy toàn bộ widget với bộ lọc chung (cross-filter)
- `GET / POST / PATCH / DELETE /api/v1/analytics/reports`: Báo cáo tuỳ chỉnh; chạy ngay; lịch DAILY / WEEKLY / MONTHLY; lịch sử chạy

## 3. Nguồn dữ liệu và chỉ số

### PR / TTNS (`pr`)

Danh mục PR / TTNS theo phạm vi người xem; hồ sơ mật chỉ hiện với người có quyền.

- Quyền cần có: `pr.read` (phạm vi theo vai trò). Nguồn: purchase_requests, pr_plan_links, categories, departments, projects, users, teams, vendors. Drill-down tới: `pr`.
- Chiều phân tích: Mã PR (`code`); Trạng thái (`status`); Mức ưu tiên (`priority`); Loại PR (`pr_type`); Loại mua sắm (`purchase_type`); CAPEX / OPEX (`expense_type`); Mảng mua sắm (`category`); Đơn vị yêu cầu (`department`); Dự án (`project`); Người phụ trách (`pic`); Team (`team`); Nhà cung cấp (`vendor`); Cha / con (`hierarchy`); Trong / ngoài kế hoạch (`plan_link`); Trách nhiệm chậm (`delay_responsibility`); Tình trạng hạn (`deadline_status`); Tuổi PR (ngày làm việc) (`aging_bucket`); Ngày tạo (`created_at`, theo năm/quý/tháng/tuần/ngày); Ngày TTNS được duyệt (`ttns_approved_date`, theo năm/quý/tháng/tuần/ngày); Ngày Procurement nhận (`received_date`, theo năm/quý/tháng/tuần/ngày); Ngày chấp nhận PR (`accepted_date`, theo năm/quý/tháng/tuần/ngày); Hạn hoàn thành (`deadline`, theo năm/quý/tháng/tuần/ngày); Ngày đóng (`closed_at`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số PR (gồm cha và con) (`pr_count`) | COUNT | Tổng số bản ghi PR trong phạm vi, gồm cả PR cha và PR con. | count(PR) |
| Số đầu việc PR (`work_items`) | COUNT | Số PR lá: PR cha đã tách PR con không được đếm, để không tính trùng Parent / Child. | count(PR không có PR con) |
| PR đang xử lý (`active`) | COUNT | PR lá chưa đóng / huỷ, không gồm nháp. | count(PR lá, trạng thái ∉ {DRAFT, CLOSED, CANCELLED}) |
| PR quá hạn (`overdue`) | COUNT | PR lá đang xử lý có hạn hoàn thành trước hôm nay. | count(PR đang xử lý, deadline < hôm nay) |
| PR đã đóng (`closed`) | COUNT | PR lá đã đóng. | count(PR lá, CLOSED) |
| Tỷ lệ hoàn thành đúng hạn (`completion_rate_pct`) | PERCENT | Trong các PR lá có hạn (trừ PR huỷ), tỷ lệ PR đã đóng không muộn hơn hạn. Lọc theo "Hạn hoàn thành" trong kỳ sẽ ra đúng KPI PR_COMPLETION_RATE. | PR lá đóng ≤ hạn ÷ PR lá có hạn (trừ huỷ) × 100 |
| Thời gian xử lý TB (ngày LV) (`avg_processing_days`) | DAYS | Số ngày làm việc trung bình từ ngày chấp nhận PR đến ngày đóng, với PR lá đã đóng (cùng công thức KPI AVG_PROCESSING_DAYS). | Σ ngày LV (accepted_date → closed_at) ÷ số PR |
| Tuổi TB PR đang xử lý (ngày LV) (`avg_aging_days`) | DAYS | Số ngày làm việc từ ngày Procurement nhận PR (hoặc ngày gửi / tạo) đến hôm nay, với PR đang xử lý. | Σ ngày LV (received_date → hôm nay) ÷ số PR đang xử lý |
| TTNS duyệt → Procurement nhận (ngày LV) (`avg_receive_wait_days`) | DAYS | Thời gian chờ từ ngày TTNS được duyệt đến ngày Procurement nhận hồ sơ lần đầu (không thuộc thời gian xử lý của Procurement). Chỉ tính PR gốc. | Σ ngày LV (ttns_approved_date → received_date) ÷ số PR gốc |
| Thời gian bổ sung hồ sơ (ngày LV) (`avg_doc_completion_days`) | DAYS | Từ ngày nhận PR lần đầu đến ngày nhận đủ hồ sơ hợp lệ. Chỉ tính PR gốc. | Σ ngày LV (received_date → docs_complete_date) ÷ số PR gốc |
| Ngân sách PR (VND) (`budget_vnd`) (tiền) | VND | Ngân sách được duyệt của PR gốc (không cộng PR con vì PR con là phần tách từ ngân sách PR cha), trừ PR huỷ. | Σ budget_amount_vnd (PR gốc, ≠ CANCELLED) |
| Tỷ lệ mua sắm ngoài kế hoạch (`unplanned_pct`) | PERCENT | Tỷ lệ PR gốc (trừ huỷ) không liên kết hạng mục kế hoạch nào. | PR gốc không có liên kết kế hoạch ÷ PR gốc × 100 |

### Dòng hàng PR → TTMS → Hợp đồng (`pr_line`)

Mỗi dòng hàng của PR gốc và số lượng / giá trị đã đưa vào TTMS và hợp đồng (cộng cả dòng của PR con trỏ về dòng gốc).

- Quyền cần có: `pr.read` (phạm vi theo vai trò). Nguồn: pr_line_items, ttms_lines, ttms, contract_lines, contracts. Drill-down tới: `pr`.
- Chiều phân tích: PR gốc (`pr`); Hàng hoá / dịch vụ (`item`); Mảng mua sắm (`category`); Đơn vị yêu cầu (`department`); Tình trạng đặt hàng (`mapping_status`); Tình trạng hợp đồng (`contract_status`); Ngày tạo dòng (`created_at`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số dòng hàng (`lines`) | COUNT | Số dòng hàng của PR gốc (phạm vi mua sắm gốc). | count(dòng PR gốc) |
| Số lượng yêu cầu (`quantity`) | NUMBER | Tổng số lượng yêu cầu trên dòng gốc. | Σ quantity |
| Số lượng đã tách PR con (`split_qty`) | NUMBER | Tổng số lượng đã chuyển sang các dòng PR con. | Σ quantity dòng con |
| Số lượng đã đưa vào TTMS (`ordered_qty`) | NUMBER | Số lượng trên các TTMS chưa huỷ / từ chối, của dòng gốc và dòng con. | Σ ttms_lines.quantity |
| Số lượng còn lại (`remaining_qty`) | NUMBER | Số lượng yêu cầu chưa đưa vào TTMS. | Σ max(quantity − đã đặt, 0) |
| Số lượng đã ký hợp đồng (`contracted_qty`) | NUMBER | Số lượng trên dòng hợp đồng chưa huỷ. | Σ contract_lines.quantity |
| Số TTMS liên quan (`ttms_count`) | COUNT | Tổng số lượt TTMS gắn với từng dòng (1 TTMS gom nhiều dòng sẽ được đếm theo từng dòng). | Σ số TTMS của dòng |
| Dự toán (VND) (`est_vnd`) (tiền) | VND | Dự toán dòng gốc. | Σ est_amount_vnd |
| Giá trị TTMS (VND) (`awarded_vnd`) (tiền) | VND | Giá trị (gồm VAT) trên TTMS chưa huỷ. | Σ ttms_lines.total_vnd |
| Giá trị hợp đồng (VND) (`contracted_vnd`) (tiền) | VND | Giá trị dòng hợp đồng chưa huỷ. | Σ contract_lines.total_vnd |

### Checklist hồ sơ PR (`checklist`)

Từng hồ sơ trong checklist tiếp nhận của PR.

- Quyền cần có: `pr.read` (phạm vi theo vai trò). Nguồn: pr_checklist_items, purchase_requests. Drill-down tới: `pr`.
- Chiều phân tích: Trạng thái hồ sơ (`status`); Bắt buộc / tuỳ chọn (`requirement`); Hồ sơ (`document`); Mảng mua sắm (`category`); Đơn vị yêu cầu (`department`); Trạng thái PR (`pr_status`); Ngày cập nhật (`updated_at`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số hồ sơ (`items`) | COUNT | Số mục checklist. | count(mục) |
| Hồ sơ bắt buộc còn thiếu (`missing_mandatory`) | COUNT | Mục bắt buộc đang thiếu hoặc phải bổ sung. | count(MANDATORY, status ∈ {MISSING, NEED_REVISION}) |
| Mức sẵn sàng hồ sơ (`readiness_pct`) | PERCENT | Tỷ lệ mục đã được chấp nhận, miễn hoặc không áp dụng. | mục ACCEPTED / WAIVED / NOT_APPLICABLE ÷ tổng mục × 100 |
| Số PR (`prs`) | COUNT | Số PR có mục checklist. | count(distinct PR) |

### Quyết định tiếp nhận PR (`intake_decision`)

Các quyết định Accept / Accept with Conditions / Return / Reject.

- Quyền cần có: `pr.read` (phạm vi theo vai trò). Nguồn: pr_intake_decisions, purchase_requests. Drill-down tới: `pr`.
- Chiều phân tích: Quyết định (`decision`); Người quyết định (`decided_by`); Đơn vị yêu cầu (`department`); Ngày quyết định (`decided_at`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số quyết định (`decisions`) | COUNT | Số lượt quyết định tiếp nhận. | count(quyết định) |
| Số PR (`prs`) | COUNT | Số PR có quyết định. | count(distinct PR) |
| Hồ sơ bắt buộc thiếu TB (`avg_missing`) | NUMBER | Số hồ sơ bắt buộc còn thiếu trung bình tại thời điểm quyết định. | Σ missing_mandatory ÷ số quyết định |

### SLA & Milestone (`sla`)

Từng mốc SLA của PR: số ngày làm việc đã dùng (đã trừ tạm dừng được duyệt), chênh lệch so với mục tiêu và trạng thái tại hôm nay.

- Quyền cần có: `pr.read` (phạm vi theo vai trò). Nguồn: v_pr_sla (pr_sla_milestones, sla_pauses, lịch làm việc), purchase_requests. Drill-down tới: `pr`.
- Chiều phân tích: Mốc (`milestone`); Mã mốc (`milestone_code`); Trạng thái SLA (`state`); Người thực hiện (`owner`); Team (`team`); Mức ưu tiên (`priority`); Loại mua sắm (`purchase_type`); Mảng mua sắm (`category`); Ngày hoàn thành mốc (`actual_end`, theo năm/quý/tháng/tuần/ngày); Ngày kết thúc kế hoạch (`planned_end`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số mốc (`milestones`) | COUNT | Số mốc SLA (không gồm mốc bỏ qua). | count(mốc ≠ SKIPPED) |
| Mốc hoàn thành (`done`) | COUNT | Mốc đã có ngày hoàn thành. | count(DONE_ON_TIME + DONE_LATE) |
| Tuân thủ SLA (`compliance_pct`) | PERCENT | Tỷ lệ mốc hoàn thành trong số ngày làm việc mục tiêu, đã trừ tạm dừng được duyệt (lọc "Ngày hoàn thành mốc" theo kỳ sẽ ra đúng KPI SLA_COMPLIANCE). | mốc đúng hạn ÷ mốc hoàn thành × 100 |
| Mốc quá hạn đang mở (`overdue`) | COUNT | Mốc đang thực hiện đã vượt số ngày mục tiêu. | count(OVERDUE) |
| Mốc có nguy cơ trễ (`at_risk`) | COUNT | Mốc đang thực hiện đã dùng ≥ ngưỡng cảnh báo (sla.at_risk_ratio) số ngày mục tiêu. | count(AT_RISK) |
| Ngày thực hiện TB (`avg_elapsed_days`) | DAYS | Số ngày làm việc đã dùng trung bình (trừ tạm dừng). | Σ elapsed_days ÷ số mốc đã bắt đầu |
| Chênh lệch TB so với mục tiêu (`avg_variance_days`) | DAYS | Ngày đã dùng trừ ngày mục tiêu; dương là chậm. | Σ (elapsed − target) ÷ số mốc đã bắt đầu |
| Ngày tạm dừng (`paused_days`) | DAYS | Tổng ngày làm việc tạm dừng SLA đã được duyệt (chờ đơn vị yêu cầu, nhà cung cấp...). | Σ paused_days |

### Tạm dừng SLA / nguyên nhân chờ (`sla_pause`)

Các yêu cầu tạm dừng SLA theo bên phải chờ; dùng phân tích điểm nghẽn và nguyên nhân gốc.

- Quyền cần có: `pr.read` (phạm vi theo vai trò). Nguồn: sla_pauses, purchase_requests. Drill-down tới: `pr`.
- Chiều phân tích: Bên phải chờ (`waiting_party`); Mốc (`milestone_code`); Trạng thái duyệt (`status`); Ngày bắt đầu (`start_date`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số lần tạm dừng (`pauses`) | COUNT | Số yêu cầu tạm dừng SLA. | count(tạm dừng) |
| Ngày chờ được duyệt (ngày LV) (`approved_days`) | DAYS | Tổng ngày làm việc của các khoảng tạm dừng đã duyệt (khoảng chưa kết thúc tính đến hôm nay). | Σ ngày LV (start_date → end_date) |

### Công việc (Task) (`task`)

Mọi công việc (gắn PR hoặc hành chính / báo cáo / thanh toán...), theo phạm vi người xem.

- Quyền cần có: `task.read` (phạm vi theo vai trò). Nguồn: tasks, users, teams. Drill-down tới: `task`.
- Chiều phân tích: Trạng thái (`status`); Mức ưu tiên (`priority`); Người thực hiện (`assignee`); Team (`team`); Gắn PR / việc khác (`work_type`); Tình trạng hạn (`deadline_status`); Hạn (`deadline`, theo năm/quý/tháng/tuần/ngày); Ngày hoàn thành (`completed_date`, theo năm/quý/tháng/tuần/ngày); Ngày tạo (`created_at`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số task (`tasks`) | COUNT | Số task trong phạm vi. | count(task) |
| Task đang mở (`active`) | COUNT | Task chưa hoàn thành / huỷ. | count(status ∉ {done, cancelled}) |
| Task quá hạn (`overdue`) | COUNT | Task đang mở có hạn trước hôm nay. | count(đang mở, deadline < hôm nay) |
| Task hoàn thành (`done`) | COUNT | Task đã hoàn thành. | count(done) |
| Hoàn thành đúng hạn (`on_time_pct`) | PERCENT | Trong các task có hạn (trừ huỷ), tỷ lệ đã hoàn thành không muộn hơn hạn (lọc "Hạn" theo kỳ sẽ ra đúng KPI TASK_ON_TIME). | task done ≤ hạn ÷ task có hạn × 100 |

### TTMS / PO (`ttms`)

Tờ trình mua sắm: giá trị, thời gian duyệt nội bộ và HĐQLMS, tiết kiệm.

- Quyền cần có: `ttms.read` (phạm vi theo vai trò). Nguồn: ttms, ttms_lines, ttms_approvals, pr_line_items. Drill-down tới: `ttms`.
- Chiều phân tích: Trạng thái (`status`); Cấp duyệt (`route`); Người lập (`prepared_by`); Team (`team`); Ngày trình (`submitted_at`, theo năm/quý/tháng/tuần/ngày); Ngày duyệt nội bộ (`internal_approved_at`, theo năm/quý/tháng/tuần/ngày); Ngày duyệt cuối (`approved_at`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số TTMS (`ttms`) | COUNT | Số tờ trình mua sắm. | count(TTMS) |
| TTMS đã duyệt (`approved`) | COUNT | TTMS đã được duyệt cuối. | count(APPROVED) |
| Giá trị TTMS (VND) (`value_vnd`) (tiền) | VND | Giá trị gồm VAT của TTMS chưa huỷ / từ chối. | Σ ttms.total_vnd |
| Tiết kiệm (VND) (`savings_vnd`) (tiền) | VND | Dự toán phần số lượng đưa vào TTMS trừ giá trị TTMS được duyệt (cùng công thức KPI SAVINGS_VND). | Σ (dự toán × SL TTMS ÷ SL dòng − giá trị TTMS) |
| Tỷ lệ tiết kiệm (`savings_pct`) (tiền) | PERCENT | Tiết kiệm ÷ dự toán tương ứng. | Σ tiết kiệm ÷ Σ dự toán × 100 |
| Thời gian trình → duyệt cuối (ngày LV) (`avg_cycle_days`) | DAYS | Ngày làm việc từ ngày trình đến ngày duyệt cuối. | Σ ngày LV ÷ số TTMS đã duyệt |
| Thời gian duyệt nội bộ (ngày LV) (`avg_internal_days`) | DAYS | Ngày làm việc từ ngày trình đến khi Procurement duyệt nội bộ xong. | Σ ngày LV ÷ số TTMS |
| Thời gian duyệt HĐQLMS (ngày LV) (`avg_committee_days`) | DAYS | Ngày làm việc từ duyệt nội bộ đến duyệt cuối của HĐQLMS. | Σ ngày LV ÷ số TTMS cấp HĐQLMS |
| Tỷ lệ bị trả lại / từ chối (`rework_pct`) | PERCENT | Tỷ lệ TTMS đã trình có ít nhất 1 lần bị trả lại hoặc từ chối. | TTMS bị trả lại / từ chối ÷ TTMS đã trình × 100 |

### Lượt phê duyệt TTMS (`approval`)

Từng bước duyệt nội bộ và HĐQLMS: người duyệt, kết quả, thời gian xử lý.

- Quyền cần có: `ttms.read` (phạm vi theo vai trò). Nguồn: ttms_approvals, ttms, users. Drill-down tới: `ttms`.
- Chiều phân tích: Cấp duyệt (`stage`); Bước / ghế (`level`); Người duyệt (`approver`); Kết quả (`status`); Ngày quyết định (`decided_at`, theo năm/quý/tháng/tuần/ngày); Ngày nhận hồ sơ duyệt (`activated_at`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số lượt duyệt (`steps`) | COUNT | Số bước duyệt (không gồm bước bị thay thế khi trình lại). | count(bước) |
| Đã quyết định (`decided`) | COUNT | Bước đã có quyết định. | count(decided_at ≠ ∅) |
| Đang chờ duyệt (`pending`) | COUNT | Bước đang chờ người duyệt. | count(pending) |
| Trả lại / từ chối (`returned`) | COUNT | Bước có quyết định trả lại hoặc từ chối. | count(returned + rejected) |
| Thời gian duyệt TB (giờ) (`avg_turnaround_hours`) | HOURS | Số giờ trung bình từ khi bước duyệt được kích hoạt đến khi có quyết định (cùng công thức KPI APPROVAL_TURNAROUND_HOURS). | Σ (decided_at − activated_at) ÷ số bước |
| Thời gian đang chờ TB (giờ) (`avg_pending_hours`) | HOURS | Số giờ trung bình các bước đang chờ đã nằm ở người duyệt. | Σ (hiện tại − activated_at) ÷ số bước đang chờ |

### Chi tiêu theo TTMS được duyệt (`spend`)

Từng dòng của TTMS đã duyệt cuối: nhà cung cấp, mảng, đơn vị, đơn giá; dùng phân tích chi tiêu, tiết kiệm và lịch sử giá.

- Quyền cần có: `ttms.read` (phạm vi theo vai trò). Nguồn: ttms_lines, ttms, pr_line_items, purchase_requests, vendors, catalog_items. Drill-down tới: `ttms`.
- Chiều phân tích: Nhà cung cấp (`vendor`); Loại NCC (OEM / NPP / SI...) (`vendor_type`); Tình trạng NCC (`vendor_status`); Mảng mua sắm (`category`); Đơn vị yêu cầu (`department`); Dự án (`project`); CAPEX / OPEX (`expense_type`); Hàng hoá / dịch vụ (`item`); Ngày duyệt TTMS (`approved_at`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số dòng (`lines`) | COUNT | Số dòng TTMS đã duyệt. | count(dòng) |
| Số TTMS (`ttms`) | COUNT | Số TTMS đã duyệt. | count(distinct TTMS) |
| Chi tiêu (VND) (`spend_vnd`) (tiền) | VND | Giá trị gồm VAT của dòng TTMS được duyệt. | Σ ttms_lines.total_vnd |
| Dự toán tương ứng (VND) (`baseline_vnd`) (tiền) | VND | Dự toán của phần số lượng đưa vào TTMS. | Σ est_amount_vnd × SL TTMS ÷ SL dòng |
| Tiết kiệm (VND) (`savings_vnd`) (tiền) | VND | Dự toán tương ứng trừ giá trị TTMS (cùng công thức KPI SAVINGS_VND). | Σ (dự toán tương ứng − giá trị TTMS) |
| Đơn giá TB (VND) (`avg_unit_price_vnd`) (tiền) | VND | Đơn giá trước VAT quy đổi VND, trung bình theo dòng. | Σ unit_price × tỷ giá ÷ số dòng |
| Đơn giá thấp nhất (VND) (`min_unit_price_vnd`) (tiền) | VND | Đơn giá thấp nhất đã mua. | min(unit_price × tỷ giá) |
| Đơn giá cao nhất (VND) (`max_unit_price_vnd`) (tiền) | VND | Đơn giá cao nhất đã mua. | max(unit_price × tỷ giá) |
| Giá tham chiếu danh mục (VND) (`reference_price_vnd`) (tiền) | VND | Giá tham chiếu của hàng hoá trong danh mục chuẩn (benchmark). | avg(catalog_items.reference_price) |

### Kế hoạch ngân sách & mua sắm (`plan`)

Hạng mục kế hoạch năm và mức thực hiện: ngân sách duyệt, đã phân bổ cho PR, còn lại, tiến độ nộp PR.

- Quyền cần có: `plan.read` (phạm vi theo vai trò). Nguồn: plan_items, pr_plan_links, purchase_requests. Drill-down tới: `plan`.
- Chiều phân tích: Năm ngân sách (`fiscal_year`); Trạng thái (`status`); Loại kế hoạch (`plan_type`); Đơn vị (`department`); Mảng mua sắm (`category`); Dự án (`project`); CAPEX / OPEX (`expense_type`); Loại mua sắm (`purchase_type`); Mức ưu tiên (`priority`); Người phụ trách (`pic`); Quý dự kiến trình (`planned_quarter`); Tiến độ nộp PR (`progress`); Ngày dự kiến nhận PR (`planned_pr_receive_date`, theo năm/quý/tháng/tuần/ngày); Ngày dự kiến hoàn thành (`planned_completion_date`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số hạng mục (`items`) | COUNT | Số hạng mục kế hoạch. | count(hạng mục) |
| Ngân sách được duyệt (VND) (`approved_vnd`) | VND | Ngân sách được duyệt hiện hành của hạng mục đã duyệt. | Σ approved_amount_vnd (APPROVED, CLOSED) |
| Ngân sách duyệt ban đầu (VND) (`original_vnd`) | VND | Ngân sách duyệt lần đầu (Original plan), trước các lần điều chỉnh. | Σ original_approved_vnd |
| Đã phân bổ cho PR (VND) (`allocated_vnd`) | VND | Tổng số tiền phân bổ từ hạng mục cho PR gốc chưa huỷ (không cộng PR con). | Σ pr_plan_links.allocated_amount_vnd |
| Ngân sách còn lại (VND) (`remaining_vnd`) | VND | Ngân sách duyệt trừ số đã phân bổ. | Σ (approved − allocated) |
| Sử dụng ngân sách (`utilization_pct`) | PERCENT | Đã phân bổ ÷ ngân sách duyệt (cùng công thức KPI BUDGET_UTILIZATION). | Σ allocated ÷ Σ approved × 100 |
| Hoàn thành kế hoạch (đã có PR) (`completion_pct`) | PERCENT | Tỷ lệ hạng mục đã duyệt có PR được nộp (cùng ý nghĩa KPI PLAN_COMPLETION). | hạng mục có PR ÷ hạng mục đã duyệt × 100 |
| Hạng mục chậm nộp PR (`delayed_items`) | COUNT | Hạng mục đã duyệt, quá ngày dự kiến nhận PR mà chưa có PR. | count(APPROVED, chưa có PR, planned_pr_receive_date < hôm nay) |
| Dự báo chi tiêu cuối năm (VND) (`forecast_vnd`) | VND | Đã phân bổ của hạng mục có PR + ngân sách duyệt của hạng mục chưa có PR nhưng còn dự kiến thực hiện trong năm. | Σ allocated (có PR) + Σ approved (chưa có PR, hoàn thành dự kiến trong năm) |

### Gói mua sắm (`package`)

Gói mua sắm theo phạm vi xem gói (Menu 06): trạng thái, tiến độ, chậm, mốc quá hạn, rủi ro; ngân sách kế hoạch liên kết và dự phòng chỉ cộng gói người xem được xem tài chính (pr.view_financial).

- Quyền cần có: `package.read` (phạm vi theo vai trò). Nguồn: procurement_packages, package_plan_links, plan_items, package_milestones, package_risks. Drill-down tới: `package`.
- Chiều phân tích: Mã gói (`code`); Trạng thái (`status`); Tính chất gói (`nature`); Loại gói (`package_type`); Năm ngân sách (`fiscal_year`); Đơn vị đề xuất (`department`); Người phụ trách (`pic`); Mức rủi ro (`risk_level`); CAPEX / OPEX (`expense_type`); Tình trạng tiến độ (`schedule`); Ngày dự kiến hoàn thành (`planned_completion_date`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số gói (`packages`) | COUNT | Số gói mua sắm xem được (không gồm gói đã xoá). | count(gói) |
| Gói đang thực hiện (`active`) | COUNT | Gói chưa hoàn thành và chưa huỷ. | count(status ∉ {COMPLETED, CANCELLED}) |
| Gói chậm tiến độ (`delayed`) | COUNT | Gói chưa xong đã quá ngày dự kiến hoàn thành hoặc ngày go-live yêu cầu (cùng quy tắc danh sách gói). | count(chưa xong, planned_completion < hôm nay hoặc golive < hôm nay) |
| Gói hoàn thành (`completed`) | COUNT | Gói trạng thái COMPLETED. | count(COMPLETED) |
| Hoàn thành đúng hạn (`on_time_pct`) | PERCENT | Tỷ lệ gói hoàn thành không muộn hơn ngày dự kiến (gói không có ngày dự kiến tính là đúng hạn). | hoàn thành ≤ dự kiến ÷ hoàn thành × 100 |
| Tiến độ bình quân (`avg_progress`) | PERCENT | Bình quân % tiến độ khai báo của gói đang thực hiện. | AVG(progress_pct) gói chưa xong |
| Mốc quá hạn (`overdue_milestones`) | COUNT | Mốc tiến độ của gói chưa có ngày thực tế mà đã qua ngày kế hoạch. | Σ mốc (actual_date trống, planned_date < hôm nay) |
| Rủi ro đang mở (`open_risks`) | COUNT | Rủi ro trạng thái OPEN của gói. | Σ rủi ro OPEN |
| Rủi ro cao đang mở (`high_risks`) | COUNT | Rủi ro OPEN có điểm (khả năng × tác động) từ 8 trở lên, tức mức Cao / Nghiêm trọng như tab Rủi ro. | Σ rủi ro OPEN, likelihood × impact ≥ 8 |
| Ngân sách kế hoạch liên kết (VND) (`plan_budget_vnd`) (tiền) | VND | Ngân sách duyệt của các gói kế hoạch liên kết với gói (mỗi gói kế hoạch thuộc tối đa một gói nên không cộng trùng); chỉ cộng gói người xem được xem tài chính. | Σ approved_amount_vnd (gói kế hoạch APPROVED / CLOSED liên kết) |
| Dự phòng của gói (VND) (`contingency_vnd`) (tiền) | VND | Dự phòng khai báo trên gói chưa huỷ; chỉ cộng gói người xem được xem tài chính. | Σ contingency_vnd (≠ CANCELLED) |

### Hợp đồng / phụ lục (`contract`)

Danh mục hợp đồng, phụ lục theo quyền xem (gồm quyền được cấp theo hồ sơ); giá trị chỉ cộng khi người xem được xem giá.

- Quyền cần có: `contract.read` (phạm vi theo vai trò). Nguồn: contracts, vendors, v_payment_milestones. Drill-down tới: `contract`.
- Chiều phân tích: Trạng thái (`status`); Loại hồ sơ (`doc_type`); Nhà cung cấp (`vendor`); Loại NCC (`vendor_type`); Tình trạng NCC (`vendor_status`); Người quản lý (`owner`); Thời hạn còn lại (`expiry_bucket`); Ngày ký (`signed_date`, theo năm/quý/tháng/tuần/ngày); Ngày hết hạn (`expiry_date`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số hợp đồng / phụ lục (`contracts`) | COUNT | Số hồ sơ hợp đồng và phụ lục xem được. | count(hồ sơ) |
| Đang hiệu lực (`active`) | COUNT | Hồ sơ trạng thái ACTIVE. | count(ACTIVE) |
| Sắp hết hạn (≤90 ngày) (`expiring_90`) | COUNT | Hợp đồng đang hiệu lực hết hạn trong 90 ngày tới. | count(ACTIVE, hôm nay ≤ expiry ≤ hôm nay + 90) |
| Giá trị (VND) (`value_vnd`) (tiền) | VND | Giá trị gồm VAT; hợp đồng chính và phụ lục là các giá trị riêng (phụ lục là phần bổ sung), chỉ cộng hồ sơ người xem được xem giá. | Σ total_vnd (≠ CANCELLED) |
| Đã thanh toán (VND) (`paid_vnd`) (tiền) | VND | Số đã trả ròng (trừ hoàn tiền) trên các đợt thanh toán của hồ sơ. | Σ paid_vnd |
| Giá trị còn lại (VND) (`outstanding_vnd`) (tiền) | VND | Giá trị hồ sơ trừ số đã trả. | Σ (total_vnd − paid_vnd) |

### Đợt thanh toán (kế hoạch vs thực tế) (`payment_milestone`)

Đợt thanh toán theo hợp đồng: kế hoạch, đã trả ròng, còn lại, trễ hạn, dự báo dòng tiền.

- Quyền cần có: `payment.read` (phạm vi theo vai trò). Nguồn: v_payment_milestones (payment_milestones, payments), contracts, vendors. Drill-down tới: `contract`.
- Chiều phân tích: Trạng thái thanh toán (`status`); Hợp đồng (`contract`); Nhà cung cấp (`vendor`); Người phụ trách thanh toán (`owner`); Ngày thanh toán dự kiến (`planned_date`, theo năm/quý/tháng/tuần/ngày); Tháng dự báo chi (`forecast_month`); Ngày trả gần nhất (`last_paid_date`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số đợt thanh toán (`milestones`) | COUNT | Số đợt chưa huỷ. | count(đợt ≠ huỷ) |
| Kế hoạch (VND) (`planned_vnd`) (tiền) | VND | Số tiền dự kiến (gồm VAT) của các đợt chưa huỷ. | Σ planned_total_vnd |
| Thực tế đã trả (VND) (`paid_vnd`) (tiền) | VND | Đã trả ròng = chi − hoàn tiền, chỉ tính khoản đã xác nhận PAID. | Σ paid_vnd |
| Còn phải trả (VND) (`outstanding_vnd`) (tiền) | VND | Kế hoạch trừ đã trả của các đợt chưa huỷ. | Σ (planned − paid) |
| Chênh lệch thực tế − kế hoạch (VND) (`variance_vnd`) (tiền) | VND | Đã trả trừ kế hoạch. | Σ (paid − planned) |
| Đợt quá hạn (`overdue`) | COUNT | Đợt đã qua ngày dự kiến mà chưa trả đủ. | count(OVERDUE) |
| Số tiền quá hạn (VND) (`overdue_vnd`) (tiền) | VND | Còn phải trả của các đợt quá hạn. | Σ outstanding (OVERDUE) |
| Sắp đến hạn 30 ngày (`upcoming_30`) | COUNT | Đợt chưa trả đủ, đến hạn trong 30 ngày tới. | count(chưa đủ, planned_date ≤ hôm nay + 30) |
| Số ngày trễ TB (`avg_delay_days`) | DAYS | Ngày trả cuối (hoặc hôm nay nếu chưa trả đủ) trừ ngày dự kiến, không âm. | Σ delay_days ÷ số đợt |

### Khoản thanh toán (`payment`)

Từng đề nghị / khoản thanh toán (gồm tạm ứng, giữ lại, hoàn tiền, điều chỉnh).

- Quyền cần có: `payment.read` (phạm vi theo vai trò). Nguồn: payments, payment_milestones, contracts. Drill-down tới: `contract`.
- Chiều phân tích: Trạng thái (`status`); Loại thanh toán (`payment_type`); Nhà cung cấp (`vendor`); Người lập đề nghị (`requested_by`); Ngày đề nghị (`request_date`, theo năm/quý/tháng/tuần/ngày); Ngày chi thực tế (`actual_date`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số khoản (`payments`) | COUNT | Số đề nghị / khoản thanh toán. | count(khoản) |
| Khoản đã chi (`paid`) | COUNT | Khoản đã xác nhận chi (PAID). | count(PAID) |
| Số tiền (VND) (`amount_vnd`) (tiền) | VND | Số đã chi ròng (hoàn tiền mang dấu âm) của khoản PAID. | Σ amount_vnd (PAID, hoàn tiền âm) |
| Chi đúng hạn (`on_time_pct`) | PERCENT | Trong các khoản đã chi (trừ hoàn tiền), tỷ lệ chi không muộn hơn ngày dự kiến của đợt (cùng công thức KPI PAYMENT_ON_TIME). | khoản chi ≤ ngày dự kiến ÷ khoản đã chi × 100 |
| Đề nghị → chi (ngày LV) (`avg_processing_days`) | DAYS | Ngày làm việc từ ngày đề nghị đến ngày chi. | Σ ngày LV ÷ số khoản đã chi |

### Kết quả KPI (`kpi`)

Kết quả từng KPI theo kỳ và đối tượng (Phòng / Team / nhân viên) trong phạm vi được xem.

- Quyền cần có: `kpi.read` (phạm vi theo vai trò). Nguồn: kpi_results, kpi_evaluations, kpi_definitions, kpi_periods. Drill-down tới: `kpi_evaluation`.
- Chiều phân tích: Kỳ (`period`); Loại kỳ (`period_type`); KPI (`kpi`); Mã KPI (`kpi_code`); Loại đối tượng (`subject_type`); Đối tượng (`subject`); Bộ chỉ tiêu (`scorecard`); Trạng thái đánh giá (`status`); Xếp loại (`rating`); Ngày bắt đầu kỳ (`period_start`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số kết quả KPI (`results`) | COUNT | Số dòng kết quả (1 KPI × 1 đối tượng × 1 kỳ). | count(kết quả) |
| Số đánh giá (`evaluations`) | COUNT | Số bản đánh giá (đối tượng × kỳ). | count(distinct đánh giá) |
| Tổng điểm TB (`avg_total_score`) | SCORE | Tổng điểm trung bình của các bản đánh giá (mỗi bản tính 1 lần). | Σ total_score ÷ số đánh giá |
| % đạt TB (`avg_achievement`) | PERCENT | Mức đạt trung bình của các KPI có dữ liệu. | Σ achievement_pct ÷ số KPI có dữ liệu |
| Chỉ tiêu TB (`target`) | NUMBER | Chỉ tiêu trung bình (đã quy đổi theo số tháng của kỳ với đơn vị đếm / VND). | avg(target) |
| Thực tế TB (`actual`) | NUMBER | Giá trị thực tế dùng chấm điểm (sau điều chỉnh / nhập tay). | avg(actual) |
| Điểm KPI (`score`) | SCORE | Tổng điểm có trọng số của các KPI có dữ liệu. | Σ score |
| KPI được điều chỉnh (`adjusted`) | COUNT | Số KPI tự động đã được điều chỉnh tay (có lý do). | count(is_adjusted) |

### Khối lượng công việc & năng lực (`workload`)

Mỗi nhân sự Phòng Mua sắm trong phạm vi: PR / PR con đang xử lý, task đang mở / quá hạn, việc chờ duyệt, khối lượng theo độ phức tạp và năng lực còn trống.

- Quyền cần có: `task.read` (phạm vi theo vai trò). Nguồn: users, purchase_requests, tasks, ttms_approvals, system_settings. Drill-down tới: `user`.
- Chiều phân tích: Nhân sự (`person`); Team (`team`); Mức tải (`load_level`).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số nhân sự (`people`) | COUNT | Số nhân sự Phòng Mua sắm đang hoạt động. | count(nhân sự) |
| PR / PR con đang xử lý (`active_prs`) | COUNT | PR lá đang xử lý mà nhân sự là PIC. | Σ PR lá đang xử lý |
| PR quá hạn (`overdue_prs`) | COUNT | PR lá đang xử lý đã quá hạn. | Σ PR quá hạn |
| Task đang mở (`active_tasks`) | COUNT | Task chưa xong / huỷ được giao. | Σ task đang mở |
| Task quá hạn (`overdue_tasks`) | COUNT | Task đang mở đã quá hạn. | Σ task quá hạn |
| Hạn trong 7 ngày (`due_7d`) | COUNT | Task đang mở có hạn trong 7 ngày tới. | Σ task hạn ≤ 7 ngày |
| Việc hành chính / báo cáo / thanh toán (`admin_tasks`) | COUNT | Task đang mở không gắn PR. | Σ task không gắn PR |
| Việc chờ mình duyệt (`pending_approvals`) | COUNT | Bước duyệt TTMS đang chờ nhân sự. | Σ bước pending |
| Khối lượng theo độ phức tạp (điểm) (`weighted_load`) | NUMBER | PR: khẩn 3, cao 2, trung bình 1, thấp 0,5 điểm; task: khẩn 1,5, cao 1, trung bình 0,5, thấp 0,25 điểm. | Σ điểm PR + Σ điểm task |
| Năng lực (điểm) (`capacity`) | NUMBER | Năng lực chuẩn mỗi người (cấu hình workload.capacity_points, mặc định 20). | Σ capacity |
| Năng lực còn trống (điểm) (`available`) | NUMBER | Năng lực trừ khối lượng hiện tại, không âm. | Σ max(capacity − load, 0) |

### Nhật ký hoạt động & kiểm soát (`audit`)

Mọi hoạt động được ghi nhận (đăng nhập, xem, tạo, sửa, duyệt, xuất dữ liệu, từ chối truy cập, thay đổi quyền...).

- Quyền cần có: `audit.read` (phạm vi theo vai trò). Nguồn: audit_logs, users, departments. Drill-down tới: `audit`.
- Chiều phân tích: Hành động (`action`); Phân hệ (`module`); Đối tượng (`entity`); Người thực hiện (`actor`); Đơn vị (`department`); Team (`team`); IP (`ip`); Kết quả (`result`); Thời điểm (`occurred_at`, theo năm/quý/tháng/tuần/ngày).

| Chỉ số | Đơn vị | Định nghĩa | Công thức |
|---|---|---|---|
| Số sự kiện (`events`) | COUNT | Số bản ghi nhật ký. | count(bản ghi) |
| Số người dùng (`users`) | COUNT | Số người dùng phát sinh hoạt động. | count(distinct actor) |
| Đăng nhập thất bại (`failed_logins`) | COUNT | Số lần đăng nhập sai / bị chặn. | count(login_failed + login_blocked) |
| Sự kiện bảo mật (`security_events`) | COUNT | Đăng nhập thất bại, chặn, từ chối truy cập, phát hiện dùng lại token, thay đổi người dùng / quyền. | count(sự kiện bảo mật) |
| Lượt xuất dữ liệu (`exports`) | COUNT | Số lần xuất báo cáo / dữ liệu. | count(*.export*) |

(tiền): chỉ số tiền, chỉ cộng bản ghi người xem được xem giá.

## 4. 35 dashboard mẫu

| # | Mã | Dashboard | Mô tả | Widget (nguồn dữ liệu) |
|---|---|---|---|---|
| 1 | `EXEC_360` | Executive 360 | Toàn cảnh hoạt động mua sắm: pipeline, SLA, ngân sách, tiết kiệm, thanh toán. | PR đang xử lý (pr); PR quá hạn (pr); Tuân thủ SLA (sla); Sử dụng ngân sách (plan); Tiết kiệm (VND) (spend); Còn phải trả (VND) (payment_milestone); Giá trị hợp đồng (VND) (contract); Task quá hạn (task); Đầu việc PR theo tháng nhận (pr); PR đang xử lý theo mảng (pr) |
| 2 | `DEPARTMENT_PERFORMANCE` | Hiệu quả toàn Phòng | KPI cấp Phòng và các chỉ số hiệu quả theo tháng. | Điểm KPI Phòng theo kỳ (kpi); Hoàn thành đúng hạn theo tháng hạn (pr); Tuân thủ SLA theo tháng (sla); Task đúng hạn theo tháng (task); KPI Phòng: chỉ tiêu vs thực tế (kpi) |
| 3 | `BUDGET_PLANNING` | Ngân sách & Kế hoạch mua sắm | Ngân sách kế hoạch, phân bổ, còn lại theo đơn vị / mảng. | Ngân sách được duyệt (plan); Đã phân bổ cho PR (plan); Ngân sách còn lại (plan); Sử dụng ngân sách (plan); Ngân sách theo đơn vị (plan); Hạng mục theo mảng và tiến độ (plan); Kế hoạch theo năm và loại (plan) |
| 4 | `PLANNED_VS_ACTUAL` | Kế hoạch vs Thực tế | So sánh kế hoạch và thực hiện: nhận PR, ngân sách, tiến độ, thanh toán; ngoài kế hoạch; dự báo cuối năm. | Hoàn thành kế hoạch (plan); Mua sắm ngoài kế hoạch (pr); Hạng mục chậm / chưa nộp PR (plan); Dự báo chi tiêu cuối năm (plan); Kế hoạch nhận PR theo tháng (plan); Thực tế nhận PR theo tháng (pr); Ngân sách duyệt vs phân bổ theo đơn vị (plan); Thanh toán kế hoạch vs thực tế (payment_milestone); Tiến độ kế hoạch theo ngày hoàn thành dự kiến (plan) |
| 5 | `PR_INTAKE` | Tiếp nhận PR & Sẵn sàng hồ sơ | Checklist hồ sơ, quyết định tiếp nhận, thời gian chờ trước khi Procurement xử lý. | Mức sẵn sàng hồ sơ (checklist); Hồ sơ bắt buộc còn thiếu (checklist); TTNS duyệt → Procurement nhận (pr); Thời gian bổ sung hồ sơ (pr); Hồ sơ thiếu nhiều nhất (checklist); Quyết định tiếp nhận (intake_decision); Trạng thái hồ sơ theo đơn vị (checklist) |
| 6 | `PR_PIPELINE_AGING` | Pipeline & Tuổi PR | PR đang xử lý theo bước, tuổi PR, tình trạng hạn. | PR đang xử lý (pr); Tuổi TB (ngày LV) (pr); PR quá hạn (pr); Pipeline theo trạng thái (pr); Tuổi PR (pr); Tình trạng hạn (pr); PR quá hạn theo người phụ trách (pr) |
| 7 | `PARENT_CHILD` | PR cha – con | Cấu trúc PR cha / con, phạm vi đã tách, không tính trùng. | PR theo cấp (pr); Đầu việc (không tính trùng) (pr); Số lượng yêu cầu (pr_line); Số lượng đã tách PR con (pr_line); Trạng thái theo cấp (pr); Ngân sách PR gốc theo mảng (pr) |
| 8 | `PR_TTMS_CONTRACT_MAPPING` | Liên kết PR – TTMS/PO – Hợp đồng | Dòng hàng PR gốc đã đặt hàng / ký hợp đồng bao nhiêu, còn lại bao nhiêu. | Dự toán (pr_line); Giá trị TTMS (pr_line); Giá trị hợp đồng (pr_line); Số lượng còn lại (pr_line); Tình trạng đặt hàng × hợp đồng (pr_line); Số lượng theo mảng (pr_line); PR còn nhiều số lượng chưa đặt (pr_line) |
| 9 | `PROJECT_PROCUREMENT` | Mua sắm theo dự án | PR, ngân sách, kế hoạch và chi tiêu theo dự án. | Đầu việc theo dự án (pr); Ngân sách PR theo dự án (pr); Kế hoạch theo dự án (plan); Chi tiêu theo dự án (spend) |
| 10 | `PROCUREMENT_CATEGORY` | Mảng mua sắm | Khối lượng, SLA, ngân sách, chi tiêu theo mảng mua sắm. | Đầu việc theo mảng (pr); Chi tiêu theo mảng (spend); Tuân thủ SLA theo mảng (sla); Kế hoạch theo mảng (plan) |
| 11 | `REQUESTING_UNIT` | Đơn vị yêu cầu | PR, ngân sách, chất lượng hồ sơ và thời gian chờ theo Khối / Trung tâm / Phòng / BU. | Đầu việc theo đơn vị (pr); Ngân sách PR theo đơn vị (pr); Sẵn sàng hồ sơ theo đơn vị (checklist); Thời gian chờ theo đơn vị (pr) |
| 12 | `PRIORITY_CRITICAL` | Ưu tiên & PR quan trọng | PR theo mức ưu tiên; PR khẩn / cao đang xử lý và nguy cơ trễ. | PR đang xử lý theo ưu tiên (pr); Quá hạn theo ưu tiên (pr); Mốc có nguy cơ trễ theo ưu tiên (sla); PR khẩn / cao theo người phụ trách (pr) |
| 13 | `SLA_MILESTONE` | SLA & Milestone | Tuân thủ SLA theo 15 mốc, đã trừ thời gian tạm dừng được duyệt. | Tuân thủ SLA (sla); Mốc quá hạn đang mở (sla); Mốc có nguy cơ trễ (sla); Ngày tạm dừng được duyệt (sla); Tuân thủ theo mốc (sla); Trạng thái theo mốc (sla); Xu hướng tuân thủ (sla) |
| 14 | `BOTTLENECK_ROOT_CAUSE` | Điểm nghẽn & Nguyên nhân | Mốc chậm nhất, bên phải chờ, trách nhiệm chậm (không quy toàn bộ cho Procurement). | Chênh lệch TB theo mốc (sla); Ngày chờ theo bên (sla_pause); PR chậm theo trách nhiệm (pr); Mốc quá hạn theo người thực hiện (sla) |
| 15 | `INTERNAL_APPROVAL` | Phê duyệt nội bộ | Luồng duyệt nội bộ Procurement: kết quả, thời gian, việc đang chờ. | Thời gian duyệt nội bộ (ngày LV) (ttms); Tỷ lệ bị trả lại / từ chối (ttms); Đang chờ duyệt (approval); Kết quả duyệt (approval); Thời gian duyệt theo bước (approval); Việc chờ theo người duyệt (approval) |
| 16 | `COMMITTEE_APPROVAL` | Phê duyệt HĐQLMS | Theo dõi 5 ghế HĐQLMS: kết quả, thời gian xử lý từng cấp. | Thời gian duyệt HĐQLMS (ngày LV) (ttms); Đang chờ HĐQLMS (approval); Thời gian theo ghế (approval); Kết quả theo ghế (approval); TTMS duyệt cuối theo tháng (ttms) |
| 17 | `APPROVER_TURNAROUND` | Thời gian xử lý của người duyệt | Mỗi người duyệt: số lượt, thời gian quyết định, thời gian đang chờ. | Thời gian duyệt TB theo người duyệt (approval); Xu hướng thời gian duyệt (approval); Người duyệt (approval) |
| 18 | `EMPLOYEE_PERFORMANCE` | Hiệu quả nhân viên | Điểm KPI, xếp hạng và các chỉ số theo từng nhân viên trong phạm vi. | Xếp hạng điểm KPI (kpi); Xếp loại (kpi); PR hoàn thành theo người phụ trách (pr); Tuân thủ SLA theo người thực hiện (sla); KPI chi tiết theo nhân viên (kpi) |
| 19 | `TEAM_PERFORMANCE` | Hiệu quả Team | Điểm KPI Team, hoàn thành, SLA và task theo Team. | Điểm KPI Team (kpi); Hoàn thành đúng hạn theo Team (pr); Tuân thủ SLA theo Team (sla); Task đúng hạn theo Team (task) |
| 20 | `KPI_PRODUCTIVITY` | KPI & Năng suất | Chỉ tiêu vs thực tế, mức đạt, xu hướng, điều chỉnh có lý do, truy xuất bằng chứng. | Số đánh giá (kpi); % đạt TB (kpi); KPI được điều chỉnh (kpi); Chỉ tiêu vs thực tế theo KPI (kpi); Mức đạt theo KPI (kpi); Xu hướng tổng điểm (kpi) |
| 21 | `WORKLOAD_CAPACITY` | Khối lượng & Năng lực | Khối lượng từng người theo độ phức tạp so với năng lực; việc chờ duyệt; hành chính / thanh toán / báo cáo. | Nhân sự quá tải (workload); Năng lực còn trống (workload); Mức tải (workload); Khối lượng theo Team (workload); Phân bổ công việc theo nhân sự (workload) |
| 22 | `ADMIN_REPORTING` | Hành chính & Báo cáo | Task không gắn PR (hành chính, báo cáo, thanh toán...): khối lượng, đúng hạn. | Task theo loại (task); Task hành chính đang mở / quá hạn (task); Đúng hạn theo người thực hiện (task); Task hoàn thành theo tháng (task) |
| 23 | `VENDOR_PERFORMANCE_RISK` | Nhà cung cấp & Rủi ro | Giá trị, tiết kiệm, thanh toán quá hạn theo nhà cung cấp; nhà cung cấp bị hạn chế. | Chi tiêu theo NCC (Top 10) (spend); Tiết kiệm theo NCC (Top 10) (spend); Hợp đồng theo loại NCC (contract); Đợt thanh toán quá hạn theo NCC (payment_milestone); Hợp đồng với NCC bị hạn chế (contract) |
| 24 | `SPEND_ANALYSIS` | Phân tích chi tiêu | Chi tiêu theo thời gian, mảng, đơn vị, CAPEX/OPEX, loại nhà cung cấp. | Tổng chi tiêu (spend); Số TTMS đã duyệt (spend); Chi tiêu theo tháng (spend); Chi tiêu theo mảng (spend); CAPEX / OPEX (spend); Chi tiêu theo đơn vị (spend); Chi tiêu theo loại NCC (spend) |
| 25 | `SAVINGS_COST_AVOIDANCE` | Tiết kiệm & Tránh chi phí | Tiết kiệm = dự toán tương ứng − giá trị TTMS được duyệt; ghi nhận cho người lập TTMS. | Tiết kiệm (spend); Tỷ lệ tiết kiệm (ttms); Tiết kiệm theo tháng (spend); Tiết kiệm theo mảng (spend); Tiết kiệm theo người lập TTMS (ttms) |
| 26 | `HISTORICAL_PRICE_BENCHMARK` | Lịch sử giá & Benchmark | Đơn giá đã mua theo thời gian so với giá tham chiếu danh mục. | Đơn giá theo hàng hoá (spend); Xu hướng đơn giá theo quý (spend); Đơn giá theo NCC (spend) |
| 27 | `PACKAGE_DASHBOARD` | Package Dashboard | Gói mua sắm: đang thực hiện, chậm, mốc quá hạn, rủi ro, tiến độ; ngân sách kế hoạch liên kết theo quyền xem tài chính (Menu 06, MN-7). | Gói đang thực hiện (package); Gói chậm tiến độ (package); Mốc quá hạn (package); Rủi ro cao đang mở (package); Gói theo trạng thái (package); Tình trạng tiến độ (package); Gói theo đơn vị đề xuất (package); Gói theo mức rủi ro (package); Ngân sách kế hoạch liên kết theo loại gói (package); Gói theo người phụ trách (package) |
| 28 | `CONTRACT_PORTFOLIO` | Danh mục hợp đồng | Hợp đồng / phụ lục, giá trị, đã thanh toán, còn lại (chỉ cộng hồ sơ được xem giá). | Hợp đồng / phụ lục (contract); Đang hiệu lực (contract); Giá trị (contract); Giá trị còn lại (contract); Theo trạng thái (contract); Giá trị theo NCC (Top 10) (contract); Hợp đồng chính / phụ lục (contract) |
| 29 | `CONTRACT_EXPIRY_RENEWAL` | Hết hạn & Gia hạn hợp đồng | Hợp đồng đang hiệu lực sắp hết hạn để chủ động gia hạn / tái ký. | Sắp hết hạn (≤90 ngày) (contract); Thời hạn còn lại (contract); Hết hạn theo tháng (contract); Hợp đồng cần gia hạn (contract) |
| 30 | `DELIVERY_ACCEPTANCE` | Giao hàng & Nghiệm thu | Mốc Giao hàng và Nghiệm thu: đúng hạn, đang trễ, người thực hiện. | Tuân thủ giao hàng / nghiệm thu (sla); Trạng thái (sla); Thời gian thực hiện TB (sla); Đang trễ theo người thực hiện (sla) |
| 31 | `PAYMENT_PLANNED_VS_ACTUAL` | Thanh toán kế hoạch vs thực tế | Số tiền và thời điểm thanh toán so với kế hoạch theo hợp đồng. | Chênh lệch thực tế − kế hoạch (payment_milestone); Chi đúng hạn (payment); Số ngày trễ TB (payment_milestone); Đề nghị → chi (ngày LV) (payment); Kế hoạch vs thực tế theo tháng (payment_milestone); Theo nhà cung cấp (payment_milestone) |
| 32 | `CASH_FLOW_FORECAST` | Dự báo dòng tiền | Số còn phải trả theo tháng / quý dự kiến (đợt quá hạn dồn vào tháng hiện tại). | Dự báo chi theo tháng (payment_milestone); Dự báo theo quý (payment_milestone); Dự báo theo năm (payment_milestone); Dự báo chi tiêu kế hoạch cuối năm (plan) |
| 33 | `OUTSTANDING_OVERDUE_PAYMENT` | Thanh toán còn lại & quá hạn | Đợt thanh toán quá hạn, sắp đến hạn và còn phải trả. | Đợt quá hạn (payment_milestone); Số tiền quá hạn (payment_milestone); Đến hạn 30 ngày (payment_milestone); Còn phải trả theo trạng thái (payment_milestone); Đợt quá hạn theo hợp đồng (payment_milestone) |
| 34 | `USER_ACTIVITY_SECURITY` | Hoạt động người dùng & Bảo mật | Đăng nhập, hoạt động, sự kiện bảo mật, IP. | Đăng nhập thất bại (audit); Sự kiện bảo mật (audit); Người dùng hoạt động (audit); Lượt xuất dữ liệu (audit); Hoạt động theo ngày (audit); Hoạt động theo người dùng (audit); Sự kiện bảo mật theo IP (audit) |
| 35 | `AUDIT_COMPLIANCE` | Kiểm toán & Tuân thủ | Nhật ký thay đổi theo phân hệ, đơn vị, người thực hiện; truy xuất tới bản ghi. | Sự kiện theo phân hệ (audit); Sự kiện theo đơn vị (audit); Kết quả (audit); Hành động theo đối tượng (audit) |

Loại biểu đồ hỗ trợ: KPI card, bar, stacked bar, line, area, pie, donut, combo, waterfall, funnel, heatmap, treemap, scatter, gauge, pivot, table, gantt, kanban, calendar (phần vẽ biểu đồ thuộc giao diện Flutter, giai đoạn J).

