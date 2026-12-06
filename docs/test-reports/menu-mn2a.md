# Test report: Phase MN-2a (Ngân sách gốc và chi tiết hạng mục gói)

Ngày chạy: 29/11/2026, nhánh `feature/menu-mn2-budget` (từ main `a0e7889`). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1.

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `cd backend && npm run typecheck` | sạch |
| Backend toàn bộ | `cd backend && npm test` | **315/315 đạt** (30 file) |
| Test mới | `npx vitest run test/api/budget-master.test.ts` | 7/7 đạt |
| Flutter analyze | `cd frontend && flutter analyze` | không có lỗi |
| Flutter toàn bộ | `cd frontend && flutter test` | **62/62 đạt** |
| Test Flutter mới | `flutter test test/budget_test.dart` | 3/3 đạt |
| E2E trình duyệt | — | **Chưa chạy** cho MN-2a |

## Nội dung kiểm thử API (`test/api/budget-master.test.ts`)
1. Tạo ngân sách gốc: chặn người không có `budget.manage` (requestor, finance), dự phòng > ngân sách, trùng mã trong năm; người lập không tự duyệt; phạm vi đọc theo đơn vị (ngân sách của đơn vị khác trả 404, không có trong danh sách).
2. Sau khi duyệt: sửa số tiền bị chặn (`BUDGET_LOCKED`), đổi tên được, `version` cũ bị từ chối; điều chỉnh do người khác duyệt, chỉ 1 điều chỉnh chờ; audit đủ các hành động.
3. Trần phân bổ: gói 600tr + gói 400tr trên ngân sách 1 tỷ (dự phòng 100tr) bị chặn `BUDGET_EXCEEDED` (vượt 100tr), gói vẫn ở SUBMITTED; duyệt 300tr thì đạt, khả dụng = 0; hạ trần xuống dưới phần đã phân bổ bị chặn.
4. Bổ sung ngân sách gói vượt trần ngân sách gốc bị chặn, số tiền gói giữ nguyên.
5. Ngân sách chưa duyệt / khác năm bị chặn.
6. Gói đã duyệt từ trước gắn ngân sách lần đầu có kiểm tra trần; không chuyển sang ngân sách khác.
7. Chi tiết hạng mục: 3 × 1.234.567,89 × (1 − 5%) × (1 + 10%) = 3.870.370,34 (làm tròn đúng); sửa số lượng tính lại; `version` cũ bị từ chối; cảnh báo vượt ngân sách gói; ngân sách gốc không cộng chi tiết; xoá mềm; người không có quyền sửa bị chặn; audit.
