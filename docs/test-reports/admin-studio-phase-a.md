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
