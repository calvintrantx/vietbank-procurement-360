# Thiết kế: "Việc cần chú ý" và bản tóm tắt hằng ngày (AI Agent, Lớp 1)

Designed by Calvin Tran. Ngày 10/12/2026. Trạng thái: **Calvin đã duyệt 10/12/2026**, kèm điều chỉnh ở mục 9.

## 1. Mục đích

Calvin muốn một "agent" tự động cập nhật và tóm tắt cho người dùng những việc cần chú ý. Hôm nay hệ thống đã phát hiện được các việc này (`runReminders` trong `backend/src/modules/notifications/service.ts`), nhưng mỗi việc thành **một thông báo rời**, chỉ phát **một lần cho mỗi mốc**. Hệ quả: người phụ trách nhiều hồ sơ bị ngợp, và hồ sơ trễ kéo dài không còn được nhắc lại.

Lớp 1 (thiết kế này) trả lời câu hỏi "hôm nay tôi phải xử lý gì" bằng dữ liệu hiện tại, xác định, **không dùng LLM**. Lớp 2 (sau, khi LLM nội bộ chạy thật, D-35) sẽ dùng lại dịch vụ này làm công cụ cho AI Copilot để viết nhận định và trả lời hỏi đáp.

## 2. Mục tiêu / Không làm / Thất bại dù chạy được

**Mục tiêu**
- Dịch vụ `attention` tính cho từng người danh sách việc cần chú ý **tại thời điểm hỏi**, lọc đúng phạm vi quyền.
- Màn hình "Việc cần chú ý" và thẻ tóm tắt trên Dashboard.
- Mỗi ngày làm việc, mỗi người có việc nhận đúng **một** thông báo tóm tắt trong app.

**Không làm (Lớp 1)**
- Nhận định bằng AI, hỏi đáp (Lớp 2).
- Kênh Teams. Email: không viết transport mới. Khi CNTT cấp SMTP, việc bật email là bước sau (xem mục 6.6).
- Thao tác ngay từ bản tóm tắt (duyệt, giao việc). Chỉ có link mở hồ sơ.
- Phân tích tải công việc / quá tải theo người cho Giám đốc.
- Người dùng tự chọn loại việc muốn nhận.

**Thất bại dù chạy được (anti-goals)**
- Lộ hồ sơ ngoài phạm vi, hồ sơ mật hoặc số tiền cho người không có quyền, kể cả qua nội dung thông báo đã lưu.
- Thêm nhiễu: tóm tắt rỗng, gửi trùng, gửi nhiều lần mỗi ngày.
- Số liệu lệch với màn hình SLA / nhắc việc (người dùng mất niềm tin).

## 3. Ràng buộc (từ CLAUDE.md và hiện trạng)

- Truy vấn tham số hoá qua `SqlParams`; mọi đọc dùng điều kiện phạm vi sẵn có: `prAccessCond`, `taskAccessCond`, `ttmsAccessCond`, `contractReadCond` (`backend/src/core/rbac/policy.ts`).
- Mọi ghi dữ liệu kèm `writeAudit` trong cùng `withTx`.
- Migration chỉ thêm file mới. Menu mới: dòng `nav_menus` trong dải 050–069 (file kế tiếp hiện là `063_…`), route trong `frontend/lib/main.dart`, icon có sẵn trong `NAV_ICONS` hoặc thêm cả hai phía.
- i18n `vi` và `en` đầy đủ. Không glyph mũi tên / emoji.
- Kênh email đang `SIMULATED`. Job chạy trong tiến trình API (`server.ts`), có thể chạy nhiều instance sau này (DEF-005).

## 4. Phương án đã cân nhắc

| | A. Gom thông báo đã có | **B. Dịch vụ tính theo hiện trạng (đã chọn)** | C. Báo cáo lập lịch |
|---|---|---|---|
| Cách làm | Gom thông báo nhắc việc chưa đọc 24h thành 1 tin | Module mới tính trạng thái hiện tại theo người; API, màn hình, job tóm tắt mỗi sáng | Dataset trong `datasets.ts`, người dùng đăng ký báo cáo |
| Đánh đổi | Rẻ (2–3 ngày) nhưng sai bản chất: mỗi mốc chỉ phát một lần nên hồ sơ trễ kéo dài biến mất khỏi tóm tắt | 5–8 ngày; phải giữ ngưỡng thống nhất với `runReminders` | Ra bảng số liệu, không ra danh sách việc; email bị chặn |

Calvin chọn **B** (10/12/2026) vì chỉ B phản ánh việc đang tồn đọng, và dùng lại được cho AI Lớp 2.

## 5. Đã chốt với Calvin

- Làm Lớp 1 trước, không phụ thuộc LLM.
- Tự động gửi tóm tắt (không chỉ trả lời khi được hỏi).
- Phương án B.

## 6. Thiết kế

### 6.1 Loại việc (v1)

| Mã | Nguồn | Điều kiện | Phạm vi |
|---|---|---|---|
| `SLA_OVERDUE` / `SLA_AT_RISK` | `pr_sla_milestones` IN_PROGRESS, tính bằng `computeSla` + `sla_pauses` + lịch làm việc, ngưỡng `sla.at_risk_ratio` | Như bước 1 của `runReminders` | `prAccessCond(p,'pr.read')` |
| `PR_DEADLINE` | `purchase_requests.deadline` | Đã quá hạn, hoặc còn ≤ 2 ngày; PR chưa CLOSED/CANCELLED | `prAccessCond(p,'pr.read')` |
| `TASK_DEADLINE` | `tasks.deadline` | Quá hạn hoặc ≤ 2 ngày; status todo/in_progress/blocked | `taskAccessCond(p,'task.read')` |
| `APPROVAL_WAITING_ME` | `ttms_approvals` status pending, đã activated | Người dùng là người duyệt theo logic `pendingApprovers` (assigned_user hoặc vai trò yêu cầu) | Chỉ khi là người duyệt + `ttmsAccessCond(p,'ttms.read')` |
| `CONTRACT_EXPIRY` | `contracts.expiry_date`, ACTIVE | Trong cửa sổ lớn nhất của `notification.contract_expiry_days` | `contractReadCond` |
| `CONTRACT_NOTICE` | `contracts.renewal_notice_deadline`, quyết định PENDING | Trong cửa sổ lớn nhất của `notification.contract_notice_days` | `contractReadCond` |
| `PAYMENT_DUE` | `payment_milestones` + `payment_milestone_schedule` | Quá hạn hoặc trong cửa sổ đang dùng ở bước 5 của `runReminders`; chưa trả đủ, không tạm dừng/huỷ | Có `payment.read` + `contractReadCond` trên hợp đồng |

**Ngưỡng dùng chung:** mọi ngưỡng đọc từ cùng khoá cấu hình mà `runReminders` đang dùng. Logic ngày/phân loại thuần tách vào `attention/rules.ts`. Nếu tiện, `runReminders` gọi lại các hàm này. Nếu không, phải có test khẳng định hai bên cho cùng kết quả trên cùng dữ liệu.

### 6.2 Mức độ và nhóm

- Mức: `OVERDUE` (đã trễ) > `DUE_SOON` (≤ 2 ngày, hoặc SLA AT_RISK) > `UPCOMING` (hợp đồng/thanh toán trong cửa sổ cảnh báo). Trong cùng mức, sắp theo ngày hạn tăng dần.
- Hai nhóm: **"Của tôi"** (tôi là người phụ trách / được giao / người duyệt / chủ hợp đồng) và **"Trong phạm vi của tôi"** (còn lại, thấy được nhờ phạm vi nhóm/phòng). Người có phạm vi rộng (Giám đốc) tự động thấy nhóm thứ hai, không cần sản phẩm riêng.
- API trả tổng số theo loại/mức, và tối đa 50 dòng mỗi nhóm, kèm `has_more` để mở danh sách lọc tương ứng.

### 6.3 Dữ liệu trả về và che dữ liệu

- Mỗi dòng: `kind`, `severity`, `group`, `entity` (pr/task/ttms/contract), `entity_id`, `code`, `title`, `due_date`, `days` (âm = đã trễ), `link`.
- **Không trả số tiền** ở v1 (thanh toán chỉ hiện mã hợp đồng, đợt, ngày đến hạn). Bỏ được hẳn câu hỏi quyền xem tài chính.
- Hồ sơ mật: chỉ xuất hiện nếu điều kiện phạm vi đã cho phép (các hàm `*AccessCond` đã xử lý confidential/break-glass). Không có ngoại lệ riêng.

### 6.4 API (module mới `backend/src/modules/attention/`)

- `GET /api/v1/attention`: danh sách hiện tại của người gọi. Không cần quyền mới: mỗi loại tự kiểm tra quyền đọc gốc. Người không có quyền nào (vd. Admin thuần) nhận danh sách rỗng.
- `GET /api/v1/attention/preferences`, `PUT /api/v1/attention/preferences` `{ digest_enabled: boolean }`: người dùng tự tắt/bật tóm tắt hằng ngày. Ghi `writeAudit`.
- File: `rules.ts` (thuần, unit test), `service.ts` (`attentionFor(c, p, now)`), `digest.ts` (`runDigest(pool, now)`), `routes.ts`.

### 6.5 Tóm tắt hằng ngày

- `server.ts`: thêm timer theo mẫu sẵn có, `ATTENTION_DIGEST_INTERVAL_MIN` (mặc định 15; 0 = tắt).
- `runDigest`: chạy khi giờ Việt Nam (Asia/Ho_Chi_Minh) ≥ giờ cấu hình (mặc định **07:30**) và hôm nay là **ngày làm việc** theo lịch SLA (`loadCalendar`). Với mỗi người dùng đang hoạt động, bật `digest_enabled`, chưa nhận tóm tắt hôm nay: dựng `Principal` (`loadPrincipal`), gọi `attentionFor`. **Danh sách rỗng thì không gửi.**
- **Chống trùng (DEF-005):** bảng `attention_digests(user_id, digest_date, counts jsonb, created_at)`, khoá chính `(user_id, digest_date)`. `INSERT … ON CONFLICT DO NOTHING` và tạo thông báo trong **cùng transaction**; chỉ tạo thông báo khi insert thành công. Chạy lại, chạy song song nhiều instance đều cho đúng một bản.
- **Nội dung thông báo chỉ có số đếm**, ví dụ: "Hôm nay: 3 việc đã trễ, 5 việc sắp đến hạn, 2 hồ sơ chờ bạn duyệt", link tới màn hình "Việc cần chú ý". Không ghi mã/tên hồ sơ vào bảng `notifications`: chi tiết luôn đọc trực tiếp, kiểm tra quyền tại thời điểm xem. Nhờ vậy thông báo/email đã lưu không làm lộ hồ sơ nếu quyền bị thu hồi sau đó.
- Tạo thông báo qua engine thông báo hiện có (sự kiện mới `ATTENTION_DIGEST`, mẫu vi/en, quy tắc trong `notification_rules` với `send_in_app = true`, `send_email = false` mặc định), để Admin quản lý mẫu như các thông báo khác.
- Lỗi khi xử lý một người: ghi log và bỏ qua người đó, không chặn cả lượt.

### 6.6 Email sau này

Khi có SMTP: Admin bật `send_email` trên quy tắc `ATTENTION_DIGEST`. Nội dung email cũng chỉ có số đếm + link, nên không cần duyệt lại mức phân loại dữ liệu. Ngoài phạm vi v1, chỉ cần không chặn đường này.

### 6.7 Cấu hình

Giờ gửi, bật/tắt toàn hệ thống: dùng cùng cơ chế cài đặt với `sla.at_risk_ratio` / `notification.contract_expiry_days` (`getSetting`), khoá `attention.digest_enabled` (mặc định true), `attention.digest_time` (mặc định "07:30"). Cửa sổ ≤ 2 ngày cho deadline: khoá `attention.due_soon_days` (mặc định 2). Kiểm tra giá trị khi lưu (giờ hợp lệ, số nguyên 0–30).

### 6.8 Giao diện (Flutter)

- Màn hình **"Việc cần chú ý"**: hai nhóm, mỗi mục là thẻ có nhãn mức (đỏ / cam / xám theo `BrandColors`), mã, tiêu đề, "trễ N ngày" / "còn N ngày", bấm để mở hồ sơ. Bộ lọc theo loại. Công tắc "Nhận tóm tắt mỗi sáng".
- Dashboard: thẻ "Việc cần chú ý" với 3 số đếm theo mức, bấm để mở màn hình.
- Menu: migration `063_nav_attention.sql` thêm dòng `nav_menus` (không chen vào 8 menu khoá), route trong `main.dart`.

```
Việc cần chú ý                     [x] Nhận tóm tắt mỗi sáng
Của tôi (7)
  [ĐÃ TRỄ]  PR-2026-0142  Mua máy chủ DR        trễ 3 ngày   ›
  [SẮP HẠN] TTMS-0088     Chờ bạn duyệt          2 ngày       ›
Trong phạm vi của tôi (12)
  [SẮP HẠN] HĐ-0031      Hạn báo trước gia hạn  còn 7 ngày   ›
```

### 6.9 Kiểm thử bắt buộc

- Unit (`rules.ts`): phân loại mức, biên ngày (hôm nay, ngày mai, quá hạn), múi giờ +07, ngày nghỉ.
- API: người A không thấy PR/task/hợp đồng ngoài phạm vi; hồ sơ mật chỉ hiện với người có quyền; Admin thuần nhận rỗng; nhóm "Của tôi" và "Trong phạm vi" đúng; không có trường tiền.
- Digest: chạy 2 lần (và 2 lời gọi song song) cho đúng 1 thông báo/người/ngày; rỗng thì không gửi; tắt `digest_enabled` thì không gửi; ngày nghỉ không gửi; trước giờ cấu hình không gửi; nội dung thông báo không chứa mã hồ sơ.
- Nhất quán: cùng dữ liệu thì SLA AT_RISK/OVERDUE khớp với `runReminders`.
- Flutter: widget test màn hình, thẻ Dashboard, i18n đủ khoá.
- Ghi kết quả thật vào `docs/test-reports/attention-digest.md`; cập nhật `CHANGELOG.md`, `PROJECT_STATUS.md`, thêm yêu cầu vào `pmo/data/requirements.csv` rồi chạy `python3 pmo/generate.py`.

## 7. Để người triển khai tự quyết

- Có refactor `runReminders` dùng chung `rules.ts` hay chỉ bảo đảm bằng test nhất quán.
- Cách lấy danh sách người duyệt hiệu quả cho nhiều người dùng (một truy vấn gom thay vì gọi `pendingApprovers` từng TTMS).
- Icon menu, bố cục chi tiết thẻ.

## 8. Các quyết định do Claude đề xuất

1. Gửi **07:30, chỉ ngày làm việc** theo lịch SLA; không gửi khi không có việc.
2. **Hai nhóm** "Của tôi" / "Trong phạm vi của tôi" thay vì hai sản phẩm cho chuyên viên và lãnh đạo.
3. Người dùng được **tự tắt** tóm tắt; mặc định bật.
4. Ngưỡng "sắp đến hạn" cho PR/Task là **2 ngày**, cấu hình được.

## 9. Điều chỉnh sau duyệt (Calvin, 10/12/2026: "giao Claude tự đánh giá sao cho thông báo và tương tác nhiều thông tin hữu ích và tốt nhất")

Calvin duyệt và giao Claude tối ưu nội dung. Thay đổi so với mục 6:

- **Thông báo tóm tắt có nội dung cụ thể, không chỉ số đếm:** số đếm theo mức + **tối đa 5 việc khẩn nhất** (mã, tiêu đề rút gọn, lý do, "trễ N ngày"/"còn N ngày") + "và N việc khác". **Hồ sơ mật chỉ được đếm, không ghi mã/tiêu đề** vào thông báo. Lý do: thông báo chỉ gửi trong app cho chính người đã có quyền tại thời điểm gửi; rủi ro còn lại (quyền bị thu hồi sau đó) chấp nhận được với hồ sơ thường, không chấp nhận với hồ sơ mật. Khi bật email sau này, mẫu email do Admin quyết định có dùng biến `top_items` hay không.
- **Mỗi việc có lý do và ngữ cảnh:** `reason` dạng câu (vd. "Mốc SLA EVALUATION trễ 2 ngày làm việc", "Chờ bạn duyệt bước 2 (nội bộ) đã 30 giờ"), `owner_name` (người phụ trách), `status`, `route` mở đúng màn hình.
- **Số tiền thanh toán đến hạn** (`amount_due_vnd`, chuỗi) hiển thị trên màn hình cho người có `payment.read`. Vẫn không đưa số tiền vào thông báo.
- **Chatbot dùng được:** thêm công cụ Copilot Level 1 `get_my_attention` (cùng dịch vụ, chạy dưới quyền người hỏi) để trả lời "hôm nay tôi cần xử lý gì". Đây là cầu nối sang Lớp 2.
- **Bấm thông báo tóm tắt mở thẳng màn hình "Việc cần chú ý".**
