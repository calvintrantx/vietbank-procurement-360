# Báo cáo kiểm thử: Administration Studio, Phase A (nền tảng chung)

- **Ngày chạy:** 28/11/2026
- **Nhánh:** `feature/admin-studio`
- **Môi trường:** Linux container, Node 22, PostgreSQL 16 (cài cục bộ, DB `vbp360_test`). Không có Flutter SDK trong môi trường này.
- **Nguyên tắc:** chỉ ghi "Đạt" cho test đã thực sự chạy trong lần này.

## 1. Tổng hợp

| Loại kiểm thử | Công cụ | Số ca | Kết quả |
|---|---|:-:|---|
| Toàn bộ backend (unit + API, DB thật) | Vitest + coverage V8 | 261 (25 file) | **261/261 đạt** |
| Trong đó: test mới của Phase A | Vitest | 31 | **31/31 đạt** |
| Phân tích tĩnh | `tsc --noEmit` | — | **0 lỗi** |
| Frontend (Flutter) | — | — | **Chưa kiểm thử**: Phase A không đổi frontend; môi trường không có Flutter SDK |
| E2E trên trình duyệt | — | — | Chưa kiểm thử (chưa có giao diện Studio) |
| Hiệu năng / tải / NFR | — | — | **Chưa đo**. Ngưỡng ở `docs/11-enterprise-gap-analysis.md` là mục tiêu, chưa phải kết quả |

## 2. Test mới

| File | Số ca | Nội dung chính |
|---|:-:|---|
| `test/unit/config-expression.test.ts` | 7 | Tính toán thập phân chính xác (BigInt), hàm whitelist, chặn `constructor` / `__proto__` / hàm lạ, giới hạn độ dài / độ sâu / số bước, chia cho 0, tham chiếu không khai báo |
| `test/unit/config-kinds.test.ts` | 10 | Kiểm tra bộ trường (trùng khoá, vòng công thức, preset), `checkRecordData` (bắt buộc có điều kiện, ẩn/hiện, trường tính do server), Automation (cấm APPROVE/PAY/COMMIT, dry-run), Workflow (ngõ cụt, không tới được, thiếu nhánh mặc định, vòng lặp, mô phỏng) |
| `test/api/config-studio.test.ts` | 14 | Vòng đời Maker › Checker › Approver với 3 người khác nhau; chặn tự kiểm tra / tự duyệt; phiên bản PUBLISHED bất biến (trigger DB); hẹn ngày hiệu lực; rollback; tắt khẩn cấp; xuất / nhập có checksum (giả mạo bị từ chối); đánh giá ảnh hưởng chặn xoá trường có dữ liệu; nhập Custom Field theo phạm vi (ngoài phạm vi 404, khớp với API PR), quyền sửa từng trường, khoá lạc quan; Automation chạy từ outbox, idempotent, retry tới FAILED + audit; phân quyền `config.*` theo vai trò |

## 3. Độ phủ mã (backend, V8)

| Phạm vi | Câu lệnh | Dòng |
|---|:-:|:-:|
| Toàn bộ | 79,97% | 85,98% |
| `src/modules/config` (mới) | 83,95% | 93,10% |

## 4. Giới hạn đã biết (không phải lỗi test)

- Workflow Studio mới định nghĩa / kiểm tra / mô phỏng; **chưa điều khiển hồ sơ PR thật** (Phase C, R-055).
- Chưa có giao diện Studio (Phase B).
- DB đã chạy trước đây cần cấp thêm `config.*` cho MANAGER / ADMIN / AUDITOR (liên quan I-009), vì `seedReference` chỉ cấp quyền khởi tạo cho vai trò chưa có quyền.
- Tiến trình nền Automation chạy trong process API (`AUTOMATION_INTERVAL_SEC`); chạy nhiều instance an toàn nhờ `SKIP LOCKED` và khoá duy nhất, nhưng chưa test tải.

## 5. Phase B (giao diện), chạy ngày 28/11/2026

| Loại kiểm thử | Số ca | Kết quả |
|---|:-:|---|
| `flutter analyze` | — | **0 lỗi** |
| Flutter widget test (toàn bộ) | 35 | **35/35 đạt**, trong đó 12 test mới ở `frontend/test/studio_test.dart` |
| Backend sau khi merge main | 263 (25 file) | **263/263 đạt**, `tsc` sạch |
| E2E trình duyệt `e2e/admin-studio.mjs` (Flutter Web build release + API + PostgreSQL thật, dữ liệu demo) | 20 bước | Chạy 3 lần: lần 1 **19/20** (bước "danh sách hiện v1 đang hiệu lực" không thấy trong 15 giây; API trả đúng bản hiệu lực, kiểm tra lại bằng tay thấy hiển thị đúng), lần 2 và 3 **20/20**. Chưa xác định nguyên nhân lần lỗi, ghi nhận là bước có thể chập chờn |

Luồng E2E: admin tạo quy tắc Automation từ mẫu › kiểm tra hợp lệ › trình; admin không thấy nút phê duyệt; manager kiểm tra đạt; director phê duyệt (hiệu lực ngay) › trạng thái Đã phát hành; Formula tester tính `ROUND(3*125000*1.1,0)` = 412500; màn hình giám sát Automation tải được; không có lỗi JavaScript.

Chưa kiểm thử: giao diện tiếng Anh / giao diện tối / màn hình hẹp cho Studio; rollback, tắt khẩn cấp và chạy lại run lỗi mới kiểm bằng widget test (backend đã có test API).

## 6. Form động trong PR/Task, chạy ngày 28/11/2026 (nhánh `feature/studio-dynamic-form`)

| Loại kiểm thử | Số ca | Kết quả |
|---|:-:|---|
| `flutter analyze` | — | **0 lỗi** |
| Flutter widget test (toàn bộ) | 59 | **59/59 đạt** sau khi gộp main mới nhất (53/53 trước khi gộp); mới: 11 test ở `frontend/test/custom_fields_test.dart`, 1 test ở `studio_test.dart` |
| E2E trình duyệt `e2e/dynamic-form.mjs` (Flutter Web build release + API + PostgreSQL thật, dữ liệu demo) | 15 bước | **15/15 đạt** (chạy 1 lần) |
| Backend | — | Không đổi mã backend trong nhánh này nên không chạy lại; lần chạy gần nhất trên main: 294/294 |

Widget test bao phủ: khối ẩn khi không có bộ trường / ngoài phạm vi (404); định dạng giá trị, ẩn trường có điều kiện; không có nút sửa khi không có quyền; chỉ gửi trường thay đổi kèm `version`, không gửi trường công thức; số sai định dạng chặn lưu; không thay đổi thì không gọi API; 409 tải lại; 422 hiện lỗi theo nhãn trường và giữ dữ liệu đã nhập; trình soạn bảng: thêm trường lựa chọn, giữ thuộc tính nâng cao, đánh lại thứ tự, chặn mã trùng / sai, bắt buộc công thức, xoá trường; Studio lưu bộ trường soạn bằng bảng qua `PUT /config/versions/:id`.

Luồng E2E: admin tạo bộ trường cho PR › trình; manager kiểm tra đạt; director phê duyệt (hiệu lực ngay); manager mở chi tiết một PR trong phạm vi, thấy khối "Thông tin bổ sung", mở hộp thoại (trường công thức ghi "Hệ thống tự tính khi lưu"), nhập trung tâm chi phí và số lượng 21, lưu (PUT 200); khối hiện giá trị mới và 42 do server tính; API xác nhận dữ liệu, công thức và version tăng 0 › 1; không có lỗi JavaScript. Ảnh: `docs/screenshots/dynamic-form-pr-detail.png`, `docs/screenshots/dynamic-form-edit.png`.

Chưa kiểm thử: hộp thoại Task trên trình duyệt (chỉ có widget test chung của khối), giao diện tiếng Anh / màn hình hẹp, các loại DATE / MULTI_SELECT trên trình duyệt.
