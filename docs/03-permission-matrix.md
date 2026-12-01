# 03. Ma trận phân quyền (Permission Matrix)

> Nguồn sự thật: `backend/src/core/rbac/catalog.ts`. Bảng dưới được **sinh tự động** từ file này, không gõ tay.
> Đây là cấu hình khởi tạo. Admin có thể chỉnh `role_permissions` trong DB; khi chạy, ma trận hiện hành xem tại màn hình **Người dùng & Phân quyền → Ma trận phân quyền** (API `GET /api/v1/roles`).

## 1. Mô hình RBAC 4 tầng

| Tầng | Ý nghĩa | Cách thực thi |
|---|---|---|
| Module | Nhóm chức năng: `dashboard`, `pr`, `task`, `user`, `role`, `master`, `audit` | Phần đầu của mã quyền. Menu Flutter ẩn module khi thiếu quyền `*.read`. |
| Hành động | `read`, `create`, `update`, `delete`, `assign`, `transition`, `approve`, `cancel`, `comment`, `manage`… | `requirePerm()` ở route. API trả về cờ `can_*` để UI chỉ hiện nút hợp lệ. |
| Bản ghi | Phạm vi của từng quyền (bảng mục 2) | Điều kiện SQL trong mọi truy vấn. Ngoài phạm vi trả về 404. |
| Trường | Trường tài chính `budget_amount`, `budget_amount_vnd`, `fx_rate_to_vnd` | Thiếu `pr.view_financial` trong phạm vi thì API trả `null` và liệt kê ở `masked_fields`. UI hiện biểu tượng khoá. |

## 2. Phạm vi (scope)

| Ký hiệu | Phạm vi | Với PR | Với Task |
|---|---|---|---|
| **ALL** | Toàn bộ | Mọi PR | Mọi task |
| **DEPT** | Khối / phòng | Như TEAM + PR của đơn vị yêu cầu cùng khối | Như TEAM + task giao cho người cùng khối |
| **TEAM** | Nhóm | Như OWN + PR có PIC / Backup PIC / người tạo thuộc nhóm mình | Như OWN + task giao cho thành viên nhóm |
| **OWN** | Của mình | Mình là người tạo, người đề nghị, PIC hoặc Backup PIC | Mình là người được giao, người dự phòng, người giao hoặc người tạo |
| **GRANT** | Được cấp | Chỉ hồ sơ được cấp quyền tường minh (`record_grants`, có thể đặt hạn) | Như PR |
| — | Không có quyền | | |

- Mọi phạm vi đều bao gồm hồ sơ được cấp quyền tường minh.
- Người có nhiều vai trò: lấy phạm vi **rộng nhất** của từng quyền.
- Một hành động trên PR cần đủ 3 điều kiện: thấy được PR (`pr.read`), qua được kiểm tra hồ sơ mật, và có quyền hành động đó trong phạm vi.

## 3. Ma trận quyền × vai trò (cấu hình khởi tạo)

<<<<<<< HEAD
<<<<<<< HEAD
| Quyền | Mô tả | SUPER_ADMIN | DIRECTOR | MANAGER | TEAM_LEAD | PURCHASER | PROC_ADMIN | REPORT_ADMIN | PAYMENT_ADMIN | ADMIN | COMMITTEE | COMMITTEE_VICE_CHAIR | COMMITTEE_CHAIR | FINANCE | AUDITOR | REQUESTOR | GUEST | UNIT_HEAD | LEGAL | BUSINESS_ADMIN | CONTRACT_OWNER |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `dashboard.read` | Xem dashboard theo phạm vi | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | OWN | — | OWN | — | — | — |
| `pr.read` | Xem PR/TTNS | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | OWN | GRANT | DEPT | ALL | — | GRANT |
| `pr.create` | Tạo PR | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | OWN | — | OWN | — | — | — |
| `pr.update` | Cập nhật PR (tiến độ, deadline, nguyên nhân chậm...) | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | OWN | — | OWN | — | — | — |
| `pr.delete` | Xoá mềm PR (chỉ khi DRAFT) | ALL | ALL | ALL | — | OWN | — | — | — | — | — | — | — | — | — | OWN | — | — | — | — | — |
| `pr.assign` | Phân công PIC/Backup PIC, cấp quyền xem hồ sơ | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.transition` | Chuyển bước workflow mua sắm | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.approve` | Phê duyệt / từ chối PR theo Approval Matrix | ALL | ALL | ALL | — | — | — | — | — | — | ALL | ALL | ALL | — | — | — | — | — | — | — | — |
| `pr.cancel` | Huỷ PR | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.view_financial` | Xem trường tài chính (ngân sách, giá trị) | ALL | ALL | ALL | TEAM | OWN | — | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | OWN | — | DEPT | — | — | GRANT |
| `pr.read_confidential` | Xem hồ sơ mật | — | ALL | ALL | — | — | — | — | — | — | ALL | ALL | ALL | — | ALL | — | — | — | — | — | — |
| `task.read` | Xem task | ALL | ALL | ALL | TEAM | OWN | OWN | ALL | OWN | — | — | — | — | — | ALL | — | GRANT | — | — | — | — |
| `task.create` | Tạo task/subtask | ALL | ALL | ALL | TEAM | OWN | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `task.update` | Cập nhật tiến độ, trạng thái, ngày hoàn thành | ALL | ALL | ALL | TEAM | OWN | OWN | OWN | OWN | — | — | — | — | — | — | — | — | — | — | — | — |
| `task.assign` | Giao việc, đổi người phụ trách, đổi deadline | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `task.delete` | Xoá mềm task | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `task.comment` | Bình luận task | ALL | ALL | ALL | TEAM | OWN | OWN | OWN | OWN | — | — | — | — | — | — | — | — | — | — | — | — |
| `user.read` | Xem danh sách người dùng | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL |
| `user.manage` | Tạo/sửa/khoá tài khoản, gán vai trò | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `role.manage` | Cấu hình vai trò & quyền | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `master.read` | Xem master data | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL |
| `master.approve_config` | Duyệt đề xuất thay đổi Approval Matrix (Checker) | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `master.manage` | Cấu hình master data, Approval Matrix | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `audit.read` | Xem & kiểm tra toàn vẹn audit trail | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | ALL | — | — | — | — | — | — |
| `plan.read` | Xem kế hoạch ngân sách & mua sắm | ALL | ALL | ALL | ALL | ALL | ALL | ALL | — | — | ALL | ALL | ALL | ALL | ALL | DEPT | — | DEPT | — | — | — |
| `plan.create` | Tạo hạng mục kế hoạch | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | OWN | — | OWN | — | — | — |
| `plan.update` | Sửa hạng mục kế hoạch, đề xuất điều chỉnh | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | OWN | — | DEPT | — | — | — |
| `plan.approve` | Duyệt kế hoạch và điều chỉnh kế hoạch | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `budget.manage` | Lập, sửa và đề xuất điều chỉnh ngân sách gốc (Budget Master); duyệt dùng plan.approve | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `plan.unit_confirm` | Trưởng đơn vị xác nhận / trả lại kế hoạch của đơn vị trước khi gửi Phòng Mua sắm | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | DEPT | — | — | — |
| `catalogue.manage` | Quản lý danh mục hàng hoá chuẩn và hạng mục mua sắm theo năm | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `catalogue.approve` | Duyệt hạng mục mua sắm theo năm | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.split` | Tách Parent PR thành Child PR, quản lý Line Item, liên kết kế hoạch | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.read` | Xem tờ trình mua sắm (TTMS) | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | — | — | ALL | ALL | ALL | — | ALL | — | — | — | — | — | — |
| `ttms.create` | Lập TTMS | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.update` | Sửa TTMS khi chưa khoá, trình duyệt | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.approve` | Review/duyệt TTMS cấp nội bộ Phòng Mua sắm | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.committee` | Phê duyệt TTMS cấp HĐQLMS | ALL | ALL | — | — | — | — | — | — | — | ALL | ALL | ALL | — | — | — | — | — | — | — | — |
| `rfq.read` | Xem RFQ/RFP, báo giá, so sánh giá (theo phạm vi PR) | ALL | ALL | ALL | TEAM | OWN | ALL | — | — | — | — | — | — | — | ALL | — | — | — | — | — | — |
| `rfq.manage` | Tạo RFQ/RFP, mời NCC, ghi nhận báo giá | ALL | ALL | ALL | TEAM | OWN | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `rfq.award` | Chọn nhà cung cấp trúng (khác người tạo RFQ) | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `vendor.read` | Xem nhà cung cấp | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | — | — | — | ALL | — | — |
| `vendor.manage` | Thêm/sửa nhà cung cấp | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `contract.read` | Xem hợp đồng / phụ lục / PO | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | — | — | — | ALL | — | OWN |
| `contract.create` | Tạo hợp đồng / phụ lục / PO | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `contract.update` | Cập nhật hợp đồng, Payment Milestone | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `contract.view_value` | Xem giá trị hợp đồng (che giá phía server nếu không có) | ALL | ALL | ALL | TEAM | OWN | — | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | — | — | — | — | — | OWN |
| `contract.grant` | Cấp quyền xem hợp đồng theo Access Level | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `payment.read` | Xem thanh toán | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | — | — | — | ALL | ALL | — | — | — | — | — | OWN |
| `payment.request` | Lập / cập nhật đề nghị thanh toán | ALL | ALL | ALL | TEAM | OWN | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — |
| `payment.confirm` | Xác nhận đã thanh toán (người khác người lập) | ALL | ALL | — | — | — | — | — | ALL | — | — | — | — | ALL | — | — | — | — | — | — | — |
| `delivery.read` | Xem giao hàng và nghiệm thu của hợp đồng | ALL | ALL | ALL | TEAM | OWN | ALL | — | ALL | — | — | — | — | ALL | ALL | — | — | — | — | — | — |
| `delivery.record` | Ghi nhận giao hàng, lập biên bản nghiệm thu | ALL | ALL | ALL | TEAM | OWN | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `delivery.accept` | Quyết định nghiệm thu (khác người lập biên bản) | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `notification.manage` | Cấu hình hộp thư gửi, mẫu email, quy tắc thông báo | ALL | ALL | ALL | — | — | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `notification.send` | Xem trước / sửa / duyệt & gửi email từ hộp thư Phòng Mua sắm (muasam@) | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `notification.send_committee` | Xem trước / sửa / duyệt & gửi email từ hộp thư HĐQLMS (hoidongquanlymuasam@) | ALL | ALL | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `kpi.read` | Xem kết quả KPI (của mình / nhóm / toàn phòng theo phạm vi) | ALL | ALL | ALL | TEAM | OWN | OWN | ALL | OWN | — | — | — | — | — | ALL | — | — | — | — | — | — |
| `kpi.manage` | Cấu hình KPI, bộ chỉ tiêu, kỳ đánh giá; chạy tính KPI; khoá kỳ | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `kpi.evaluate` | Nhập KPI định tính, điều chỉnh có lý do, trình kết quả (không tự đánh giá mình) | ALL | ALL | ALL | TEAM | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `dashboard.manage` | Sửa cấu hình dashboard mẫu của hệ thống | ALL | ALL | ALL | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `report.export` | Xuất dữ liệu báo cáo / dashboard ra file (có ghi nhật ký) | ALL | ALL | ALL | ALL | — | ALL | ALL | ALL | — | — | — | — | ALL | ALL | — | — | — | — | — | — |
| `kpi.approve` | Duyệt / trả lại kết quả KPI (khác người trình và người được đánh giá) | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `nav.configure` | Cấu hình Menu / Submenu: tên, icon, thứ tự, quyền, Show/Hide (trong phạm vi cho phép) | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `org.manage` | Tạo / đổi tên / di chuyển / ngừng đơn vị và loại đơn vị trong cơ cấu tổ chức | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `config.read` | Xem cấu hình Low-code, lịch sử phiên bản, giám sát Automation | ALL | ALL | ALL | — | — | — | — | — | ALL | — | — | — | — | ALL | — | — | — | — | ALL | — |
| `config.design` | Soạn cấu hình (Custom Field, Workflow, Automation), chạy thử, trình duyệt, xuất / nhập cấu hình (Maker) | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | ALL | — |
| `config.review` | Kiểm tra cấu hình đã trình (Checker), khác người soạn | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `config.approve` | Phê duyệt & publish, đặt ngày hiệu lực, rollback, bật / tắt khẩn cấp cấu hình (khác người soạn và người kiểm tra) | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ai.use` | Dùng AI Copilot (hỏi đáp, hướng dẫn, tra cứu trong phạm vi quyền dữ liệu của chính mình) | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | — | ALL |
| `ai.admin` | Cấu hình AI: bật/tắt, tính năng, provider, model, quota, ngân sách, lưu trữ, mẫu prompt (không xem nội dung hội thoại) | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `ai.monitor` | Xem giám sát AI: số lượt, token, chi phí, lỗi, vi phạm bảo mật (metadata, không có nội dung hội thoại) | ALL | ALL | ALL | — | — | — | — | — | ALL | — | — | — | — | ALL | — | — | — | — | — | — |
| `ai.kb_manage` | Soạn / xuất bản Knowledge Base của AI (người xuất bản khác người soạn phiên bản) | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
=======
| Quyền | Mô tả | SUPER_ADMIN | DIRECTOR | MANAGER | TEAM_LEAD | PURCHASER | PROC_ADMIN | REPORT_ADMIN | PAYMENT_ADMIN | ADMIN | COMMITTEE | COMMITTEE_VICE_CHAIR | COMMITTEE_CHAIR | FINANCE | AUDITOR | REQUESTOR | GUEST | UNIT_HEAD | LEGAL | BUSINESS_ADMIN | CONTRACT_OWNER |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `dashboard.read` | Xem dashboard theo phạm vi | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | OWN | — | OWN | — | — | — |
| `pr.read` | Xem PR/TTNS | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | OWN | GRANT | DEPT | ALL | — | GRANT |
| `pr.create` | Tạo PR | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | OWN | — | OWN | — | — | — |
| `pr.update` | Cập nhật PR (tiến độ, deadline, nguyên nhân chậm...) | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | OWN | — | OWN | — | — | — |
| `pr.delete` | Xoá mềm PR (chỉ khi DRAFT) | ALL | ALL | ALL | — | OWN | — | — | — | — | — | — | — | — | — | OWN | — | — | — | — | — |
| `pr.assign` | Phân công PIC/Backup PIC, cấp quyền xem hồ sơ | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.transition` | Chuyển bước workflow mua sắm | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.approve` | Phê duyệt / từ chối PR theo Approval Matrix | ALL | ALL | ALL | — | — | — | — | — | — | ALL | ALL | ALL | — | — | — | — | — | — | — | — |
| `pr.cancel` | Huỷ PR | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.view_financial` | Xem trường tài chính (ngân sách, giá trị) | ALL | ALL | ALL | TEAM | OWN | — | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | OWN | — | DEPT | — | — | GRANT |
| `pr.read_confidential` | Xem hồ sơ mật | ALL | ALL | ALL | — | — | — | — | — | — | ALL | ALL | ALL | — | ALL | — | — | — | — | — | — |
| `task.read` | Xem task | ALL | ALL | ALL | TEAM | OWN | OWN | ALL | OWN | — | — | — | — | — | ALL | — | GRANT | — | — | — | — |
| `task.create` | Tạo task/subtask | ALL | ALL | ALL | TEAM | OWN | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `task.update` | Cập nhật tiến độ, trạng thái, ngày hoàn thành | ALL | ALL | ALL | TEAM | OWN | OWN | OWN | OWN | — | — | — | — | — | — | — | — | — | — | — | — |
| `task.assign` | Giao việc, đổi người phụ trách, đổi deadline | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `task.delete` | Xoá mềm task | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `task.comment` | Bình luận task | ALL | ALL | ALL | TEAM | OWN | OWN | OWN | OWN | — | — | — | — | — | — | — | — | — | — | — | — |
| `user.read` | Xem danh sách người dùng | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL |
| `user.manage` | Tạo/sửa/khoá tài khoản, gán vai trò | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `role.manage` | Cấu hình vai trò & quyền | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `master.read` | Xem master data | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL |
| `master.approve_config` | Duyệt đề xuất thay đổi Approval Matrix (Checker) | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `master.manage` | Cấu hình master data, Approval Matrix | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `audit.read` | Xem & kiểm tra toàn vẹn audit trail | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | ALL | — | — | — | — | — | — |
| `plan.read` | Xem kế hoạch ngân sách & mua sắm | ALL | ALL | ALL | ALL | ALL | ALL | ALL | — | — | ALL | ALL | ALL | ALL | ALL | DEPT | — | DEPT | — | — | — |
| `plan.create` | Tạo hạng mục kế hoạch | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | OWN | — | OWN | — | — | — |
| `plan.update` | Sửa hạng mục kế hoạch, đề xuất điều chỉnh | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | OWN | — | DEPT | — | — | — |
| `plan.approve` | Duyệt kế hoạch và điều chỉnh kế hoạch | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `plan.unit_confirm` | Trưởng đơn vị xác nhận / trả lại kế hoạch của đơn vị trước khi gửi Phòng Mua sắm | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | DEPT | — | — | — |
| `catalogue.manage` | Quản lý danh mục hàng hoá chuẩn và hạng mục mua sắm theo năm | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `catalogue.approve` | Duyệt hạng mục mua sắm theo năm | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.split` | Tách Parent PR thành Child PR, quản lý Line Item, liên kết kế hoạch | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.read` | Xem tờ trình mua sắm (TTMS) | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | — | — | ALL | ALL | ALL | — | ALL | — | — | — | — | — | — |
| `ttms.create` | Lập TTMS | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.update` | Sửa TTMS khi chưa khoá, trình duyệt | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.approve` | Review/duyệt TTMS cấp nội bộ Phòng Mua sắm | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.committee` | Phê duyệt TTMS cấp HĐQLMS | ALL | ALL | — | — | — | — | — | — | — | ALL | ALL | ALL | — | — | — | — | — | — | — | — |
| `rfq.read` | Xem RFQ/RFP, báo giá, so sánh giá (theo phạm vi PR) | ALL | ALL | ALL | TEAM | OWN | ALL | — | — | — | — | — | — | — | ALL | — | — | — | — | — | — |
| `rfq.manage` | Tạo RFQ/RFP, mời NCC, ghi nhận báo giá | ALL | ALL | ALL | TEAM | OWN | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `rfq.award` | Chọn nhà cung cấp trúng (khác người tạo RFQ) | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `vendor.read` | Xem nhà cung cấp | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | — | — | — | ALL | — | — |
| `vendor.manage` | Thêm/sửa nhà cung cấp | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `contract.read` | Xem hợp đồng / phụ lục / PO | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | — | — | — | ALL | — | OWN |
| `contract.create` | Tạo hợp đồng / phụ lục / PO | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `contract.update` | Cập nhật hợp đồng, Payment Milestone | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `contract.view_value` | Xem giá trị hợp đồng (che giá phía server nếu không có) | ALL | ALL | ALL | TEAM | OWN | — | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | — | — | — | — | — | OWN |
| `contract.grant` | Cấp quyền xem hợp đồng theo Access Level | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `payment.read` | Xem thanh toán | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | — | — | — | ALL | ALL | — | — | — | — | — | OWN |
| `payment.request` | Lập / cập nhật đề nghị thanh toán | ALL | ALL | ALL | TEAM | OWN | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — |
| `payment.confirm` | Xác nhận đã thanh toán (người khác người lập) | ALL | ALL | — | — | — | — | — | ALL | — | — | — | — | ALL | — | — | — | — | — | — | — |
| `delivery.read` | Xem giao hàng và nghiệm thu của hợp đồng | ALL | ALL | ALL | TEAM | OWN | ALL | — | ALL | — | — | — | — | ALL | ALL | — | — | — | — | — | — |
| `delivery.record` | Ghi nhận giao hàng, lập biên bản nghiệm thu | ALL | ALL | ALL | TEAM | OWN | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `delivery.accept` | Quyết định nghiệm thu (khác người lập biên bản) | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `notification.manage` | Cấu hình hộp thư gửi, mẫu email, quy tắc thông báo | ALL | ALL | ALL | — | — | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `notification.send` | Xem trước / sửa / duyệt & gửi email từ hộp thư Phòng Mua sắm (muasam@) | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `notification.send_committee` | Xem trước / sửa / duyệt & gửi email từ hộp thư HĐQLMS (hoidongquanlymuasam@) | ALL | ALL | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `kpi.read` | Xem kết quả KPI (của mình / nhóm / toàn phòng theo phạm vi) | ALL | ALL | ALL | TEAM | OWN | OWN | ALL | OWN | — | — | — | — | — | ALL | — | — | — | — | — | — |
| `kpi.manage` | Cấu hình KPI, bộ chỉ tiêu, kỳ đánh giá; chạy tính KPI; khoá kỳ | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `kpi.evaluate` | Nhập KPI định tính, điều chỉnh có lý do, trình kết quả (không tự đánh giá mình) | ALL | ALL | ALL | TEAM | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `dashboard.manage` | Sửa cấu hình dashboard mẫu của hệ thống | ALL | ALL | ALL | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `report.export` | Xuất dữ liệu báo cáo / dashboard ra file (có ghi nhật ký) | ALL | ALL | ALL | ALL | — | ALL | ALL | ALL | — | — | — | — | ALL | ALL | — | — | — | — | — | — |
| `kpi.approve` | Duyệt / trả lại kết quả KPI (khác người trình và người được đánh giá) | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `config.read` | Xem cấu hình Low-code, lịch sử phiên bản, giám sát Automation | ALL | ALL | ALL | — | — | — | — | — | ALL | — | — | — | — | ALL | — | — | — | — | ALL | — |
| `config.design` | Soạn cấu hình (Custom Field, Workflow, Automation), chạy thử, trình duyệt, xuất / nhập cấu hình (Maker) | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | ALL | — |
| `config.review` | Kiểm tra cấu hình đã trình (Checker), khác người soạn | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `config.approve` | Phê duyệt & publish, đặt ngày hiệu lực, rollback, bật / tắt khẩn cấp cấu hình (khác người soạn và người kiểm tra) | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ai.use` | Dùng AI Copilot (hỏi đáp, hướng dẫn, tra cứu trong phạm vi quyền dữ liệu của chính mình) | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | — | ALL |
| `ai.admin` | Cấu hình AI: bật/tắt, tính năng, provider, model, quota, ngân sách, lưu trữ, mẫu prompt (không xem nội dung hội thoại) | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `ai.monitor` | Xem giám sát AI: số lượt, token, chi phí, lỗi, vi phạm bảo mật (metadata, không có nội dung hội thoại) | ALL | ALL | ALL | — | — | — | — | — | ALL | — | — | — | — | ALL | — | — | — | — | — | — |
| `ai.kb_manage` | Soạn / xuất bản Knowledge Base của AI (người xuất bản khác người soạn phiên bản) | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
>>>>>>> m4
=======
| Quyền | Mô tả | SUPER_ADMIN | DIRECTOR | MANAGER | TEAM_LEAD | PURCHASER | PROC_ADMIN | REPORT_ADMIN | PAYMENT_ADMIN | ADMIN | COMMITTEE | COMMITTEE_VICE_CHAIR | COMMITTEE_CHAIR | FINANCE | AUDITOR | REQUESTOR | GUEST | UNIT_HEAD | LEGAL | CONTRACT_OWNER |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `dashboard.read` | Xem dashboard theo phạm vi | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | OWN | — | OWN | — | — |
| `pr.read` | Xem PR/TTNS | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | OWN | GRANT | DEPT | ALL | GRANT |
| `pr.create` | Tạo PR | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | OWN | — | OWN | — | — |
| `pr.update` | Cập nhật PR (tiến độ, deadline, nguyên nhân chậm...) | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | OWN | — | OWN | — | — |
| `pr.delete` | Xoá mềm PR (chỉ khi DRAFT) | ALL | ALL | ALL | — | OWN | — | — | — | — | — | — | — | — | — | OWN | — | — | — | — |
| `pr.assign` | Phân công PIC/Backup PIC, cấp quyền xem hồ sơ | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.transition` | Chuyển bước workflow mua sắm | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.approve` | Phê duyệt / từ chối PR theo Approval Matrix | ALL | ALL | ALL | — | — | — | — | — | — | ALL | ALL | ALL | — | — | — | — | — | — | — |
| `pr.cancel` | Huỷ PR | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.view_financial` | Xem trường tài chính (ngân sách, giá trị) | ALL | ALL | ALL | TEAM | OWN | — | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | OWN | — | DEPT | — | GRANT |
| `pr.read_confidential` | Xem hồ sơ mật | ALL | ALL | ALL | — | — | — | — | — | — | ALL | ALL | ALL | — | ALL | — | — | — | — | — |
| `task.read` | Xem task | ALL | ALL | ALL | TEAM | OWN | OWN | ALL | OWN | — | — | — | — | — | ALL | — | GRANT | — | — | — |
| `task.create` | Tạo task/subtask | ALL | ALL | ALL | TEAM | OWN | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `task.update` | Cập nhật tiến độ, trạng thái, ngày hoàn thành | ALL | ALL | ALL | TEAM | OWN | OWN | OWN | OWN | — | — | — | — | — | — | — | — | — | — | — |
| `task.assign` | Giao việc, đổi người phụ trách, đổi deadline | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `task.delete` | Xoá mềm task | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `task.comment` | Bình luận task | ALL | ALL | ALL | TEAM | OWN | OWN | OWN | OWN | — | — | — | — | — | — | — | — | — | — | — |
| `user.read` | Xem danh sách người dùng | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | — | ALL | ALL | ALL |
| `user.manage` | Tạo/sửa/khoá tài khoản, gán vai trò | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — |
| `role.manage` | Cấu hình vai trò & quyền | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — |
| `master.read` | Xem master data | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL |
| `master.approve_config` | Duyệt đề xuất thay đổi Approval Matrix (Checker) | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `master.manage` | Cấu hình master data, Approval Matrix | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — |
| `audit.read` | Xem & kiểm tra toàn vẹn audit trail | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | ALL | — | — | — | — | — |
| `plan.read` | Xem kế hoạch ngân sách & mua sắm | ALL | ALL | ALL | ALL | ALL | ALL | ALL | — | — | ALL | ALL | ALL | ALL | ALL | DEPT | — | DEPT | — | — |
| `plan.create` | Tạo hạng mục kế hoạch | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | OWN | — | OWN | — | — |
| `plan.update` | Sửa hạng mục kế hoạch, đề xuất điều chỉnh | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | OWN | — | DEPT | — | — |
| `plan.approve` | Duyệt kế hoạch và điều chỉnh kế hoạch | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `plan.unit_confirm` | Trưởng đơn vị xác nhận / trả lại kế hoạch của đơn vị trước khi gửi Phòng Mua sắm | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | DEPT | — | — |
| `catalogue.manage` | Quản lý danh mục hàng hoá chuẩn và hạng mục mua sắm theo năm | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `catalogue.approve` | Duyệt hạng mục mua sắm theo năm | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `pr.split` | Tách Parent PR thành Child PR, quản lý Line Item, liên kết kế hoạch | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.read` | Xem tờ trình mua sắm (TTMS) | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | — | — | ALL | ALL | ALL | — | ALL | — | — | — | — | — |
| `ttms.create` | Lập TTMS | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.update` | Sửa TTMS khi chưa khoá, trình duyệt | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.approve` | Review/duyệt TTMS cấp nội bộ Phòng Mua sắm | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `ttms.committee` | Phê duyệt TTMS cấp HĐQLMS | ALL | ALL | — | — | — | — | — | — | — | ALL | ALL | ALL | — | — | — | — | — | — | — |
| `rfq.read` | Xem RFQ/RFP, báo giá, so sánh giá (theo phạm vi PR) | ALL | ALL | ALL | TEAM | OWN | ALL | — | — | — | — | — | — | — | ALL | — | — | — | — | — |
| `rfq.manage` | Tạo RFQ/RFP, mời NCC, ghi nhận báo giá | ALL | ALL | ALL | TEAM | OWN | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `rfq.award` | Chọn nhà cung cấp trúng (khác người tạo RFQ) | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `delivery.read` | Xem giao hàng và nghiệm thu của hợp đồng | ALL | ALL | ALL | TEAM | OWN | ALL | — | ALL | — | — | — | — | ALL | ALL | — | — | — | — | — |
| `delivery.record` | Ghi nhận giao hàng, lập biên bản nghiệm thu | ALL | ALL | ALL | TEAM | OWN | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `delivery.accept` | Quyết định nghiệm thu (khác người lập biên bản) | ALL | ALL | ALL | TEAM | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `vendor.read` | Xem nhà cung cấp | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | — | — | — | ALL | — |
| `vendor.manage` | Thêm/sửa nhà cung cấp | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `contract.read` | Xem hợp đồng / phụ lục / PO | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | — | — | — | ALL | OWN |
| `contract.create` | Tạo hợp đồng / phụ lục / PO | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `contract.update` | Cập nhật hợp đồng, Payment Milestone | ALL | ALL | ALL | TEAM | OWN | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `contract.view_value` | Xem giá trị hợp đồng (che giá phía server nếu không có) | ALL | ALL | ALL | TEAM | OWN | — | ALL | ALL | — | ALL | ALL | ALL | ALL | ALL | — | — | — | — | OWN |
| `contract.grant` | Cấp quyền xem hợp đồng theo Access Level | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `payment.read` | Xem thanh toán | ALL | ALL | ALL | TEAM | OWN | ALL | ALL | ALL | — | — | — | — | ALL | ALL | — | — | — | — | OWN |
| `payment.request` | Lập / cập nhật đề nghị thanh toán | ALL | ALL | ALL | TEAM | OWN | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — |
| `payment.confirm` | Xác nhận đã thanh toán (người khác người lập) | ALL | ALL | — | — | — | — | — | ALL | — | — | — | — | ALL | — | — | — | — | — | — |
| `notification.manage` | Cấu hình hộp thư gửi, mẫu email, quy tắc thông báo | ALL | ALL | ALL | — | — | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — |
| `notification.send` | Xem trước / sửa / duyệt & gửi email từ hộp thư Phòng Mua sắm (muasam@) | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `notification.send_committee` | Xem trước / sửa / duyệt & gửi email từ hộp thư HĐQLMS (hoidongquanlymuasam@) | ALL | ALL | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `kpi.read` | Xem kết quả KPI (của mình / nhóm / toàn phòng theo phạm vi) | ALL | ALL | ALL | TEAM | OWN | OWN | ALL | OWN | — | — | — | — | — | ALL | — | — | — | — | — |
| `kpi.manage` | Cấu hình KPI, bộ chỉ tiêu, kỳ đánh giá; chạy tính KPI; khoá kỳ | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `kpi.evaluate` | Nhập KPI định tính, điều chỉnh có lý do, trình kết quả (không tự đánh giá mình) | ALL | ALL | ALL | TEAM | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — |
| `dashboard.manage` | Sửa cấu hình dashboard mẫu của hệ thống | ALL | ALL | ALL | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — |
| `report.export` | Xuất dữ liệu báo cáo / dashboard ra file (có ghi nhật ký) | ALL | ALL | ALL | ALL | — | ALL | ALL | ALL | — | — | — | — | ALL | ALL | — | — | — | — | — |
| `kpi.approve` | Duyệt / trả lại kết quả KPI (khác người trình và người được đánh giá) | ALL | ALL | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| `nav.configure` | Cấu hình Menu / Submenu: tên, icon, thứ tự, quyền, Show/Hide (trong phạm vi cho phép) | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — |
| `org.manage` | Tạo / đổi tên / di chuyển / ngừng đơn vị và loại đơn vị trong cơ cấu tổ chức | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — |
| `ai.use` | Dùng AI Copilot (hỏi đáp, hướng dẫn, tra cứu trong phạm vi quyền dữ liệu của chính mình) | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL | ALL |
| `ai.admin` | Cấu hình AI: bật/tắt, tính năng, provider, model, quota, ngân sách, lưu trữ, mẫu prompt (không xem nội dung hội thoại) | ALL | ALL | — | — | — | — | — | — | ALL | — | — | — | — | — | — | — | — | — | — |
| `ai.monitor` | Xem giám sát AI: số lượt, token, chi phí, lỗi, vi phạm bảo mật (metadata, không có nội dung hội thoại) | ALL | ALL | ALL | — | — | — | — | — | ALL | — | — | — | — | ALL | — | — | — | — | — |
| `ai.kb_manage` | Soạn / xuất bản Knowledge Base của AI (người xuất bản khác người soạn phiên bản) | ALL | ALL | ALL | — | — | ALL | — | — | — | — | — | — | — | — | — | — | — | — | — |
>>>>>>> origin/feature/menu-restructure

## 4. Danh sách vai trò

| Mã | Tên (VI) | Tên (EN) | Trách nhiệm | Số quyền |
|---|---|---|---|:-:|
| SUPER_ADMIN | Siêu quản trị | Super Administrator | Toàn quyền trừ xem hồ sơ mật: hồ sơ mật chỉ truy cập kiểu break-glass (nhập lý do, có thời hạn, ghi audit, báo Auditor). Bắt buộc MFA (D-22). Mọi thao tác đều được ghi audit; nên giao cho rất ít người | 72 |
| DIRECTOR | Giám đốc Mua sắm | Procurement Director | Quản trị tổng thể, báo cáo, phê duyệt | 73 |
| MANAGER | Trưởng phòng Mua sắm | Procurement Manager | Quản lý nhân sự, giao việc, KPI/SLA | 59 |
| TEAM_LEAD | Trưởng nhóm | Team Lead | Điều phối, kiểm tra tiến độ, review TTMS | 36 |
| PURCHASER | Chuyên viên mua sắm | Purchaser | Nhập liệu, cập nhật PR, task, deadline, ngày hoàn thành, lập TTMS | 31 |
| PROC_ADMIN | Quản trị nghiệp vụ Mua sắm | Procurement Administrator | Hành chính nghiệp vụ: tổng hợp hồ sơ, báo cáo, theo dõi trình ký, hỗ trợ thanh toán, Task được giao | 29 |
| REPORT_ADMIN | Quản trị báo cáo | Reporting Administrator | Tổng hợp, kiểm tra và phát hành báo cáo | 19 |
| PAYMENT_ADMIN | Quản trị thanh toán | Payment Administrator | Hồ sơ thanh toán, theo dõi tiến độ, cập nhật thanh toán | 18 |
| ADMIN | Quản trị hệ thống | System Administrator | Tài khoản, kỹ thuật, cấu hình. Không đọc hồ sơ mật, không phê duyệt, không xem tài chính | 13 |
| COMMITTEE | Thành viên HĐQLMS | Procurement Committee Member | Phê duyệt TTMS cấp Hội đồng Quản lý Mua sắm | 14 |
| COMMITTEE_VICE_CHAIR | Phó Chủ tịch HĐQLMS | Procurement Committee Vice Chairman | Phê duyệt TTMS cấp HĐQLMS | 14 |
| COMMITTEE_CHAIR | Chủ tịch HĐQLMS | Procurement Committee Chairman | Phê duyệt cuối cùng TTMS cấp HĐQLMS | 14 |
| FINANCE | Tài chính / Kế toán | Finance / Accounting | Xem ngân sách, giá trị, xác nhận thanh toán | 14 |
| AUDITOR | Kiểm toán | Auditor | Chỉ đọc, kiểm tra audit trail | 21 |
| REQUESTOR | Đơn vị yêu cầu | Requestor | Tạo & theo dõi PR, đề xuất kế hoạch của đơn vị mình | 12 |
| GUEST | Khách | Guest | Chỉ xem dữ liệu được cấp quyền | 4 |
| UNIT_HEAD | Trưởng đơn vị yêu cầu | Requesting Unit Head | Xem và xác nhận / trả lại kế hoạch mua sắm của đơn vị mình trước khi gửi Phòng Mua sắm; theo dõi PR của đơn vị | 12 |
| LEGAL | Pháp chế | Legal | Xem hồ sơ phục vụ rà soát pháp lý (không xem tài chính) | 6 |
| BUSINESS_ADMIN | Quản trị cấu hình nghiệp vụ | Business Configuration Administrator | Soạn cấu hình Low-code (trường động, quy trình, tự động hoá) trong Administration Studio. Không đọc hồ sơ, không phê duyệt cấu hình của mình | 4 |
| CONTRACT_OWNER | Chủ sở hữu hợp đồng | Contract Owner | Theo dõi hợp đồng được giao | 8 |

## 5. Quy tắc bảo mật bổ sung

**Siêu quản trị (SUPER_ADMIN) và Giám đốc:** có toàn bộ quyền ở phạm vi ALL (theo yêu cầu của Calvin, 27/11/2026). Mọi thay đổi vẫn ghi audit không sửa được; maker-checker vẫn chặn tự duyệt; SUPER_ADMIN không được gán cùng AUDITOR. Nên giao cho rất ít người. **Điều chỉnh theo D-22 (01/12/2026):** SUPER_ADMIN bắt buộc MFA (chưa bật thì chỉ được đăng ký MFA, không tự tắt được) và **không có `pr.read_confidential` mặc nhiên**: hồ sơ mật chỉ truy cập kiểu break-glass (`POST /break-glass`, nhập lý do ≥ 20 ký tự, hiệu lực có hạn theo `break_glass.minutes`, ghi audit `break_glass.access`, báo Auditor qua sự kiện `BREAK_GLASS_ACCESS`). Khi nâng cấp hệ thống đang chạy, vai trò đã có giữ cấu hình hiện tại: cần cấp quyền thủ công hoặc qua màn hình phân quyền.

**Hồ sơ mật** (`is_confidential = true`). Chỉ những người sau thấy được:
- Người tham gia trực tiếp (người tạo, người đề nghị, PIC, Backup PIC);
- Người được cấp quyền tường minh trên hồ sơ đó;
- Người có `pr.read_confidential` trong phạm vi;
- SUPER_ADMIN đang trong thời hạn break-glass của đúng hồ sơ đó (PR, TTMS, hợp đồng).

Chỉ người có `pr.read_confidential` mới được cấp quyền xem hồ sơ mật cho người khác (`CONFIDENTIAL_SHARE_NOT_ALLOWED`). Task gắn với PR mật cũng bị ẩn theo.

**Admin.** Mặc định không có quyền `pr.*`, `task.*`, `audit.read`. Do đó Admin **không đọc hồ sơ, không xem tài chính, không phê duyệt**. Admin cũng không tự thay đổi vai trò hoặc trạng thái của chính mình (`SELF_PRIVILEGE_CHANGE`).

**Maker-Checker khi phê duyệt PR**
- Người tạo, người đề nghị, PIC, Backup PIC của PR không được phê duyệt PR đó (`SOD_VIOLATION`).
- Mỗi bước yêu cầu đúng vai trò trong Approval Matrix (`APPROVER_ROLE_REQUIRED`).
- Một người không được duyệt hai bước trong cùng vòng (`DUPLICATE_APPROVER`).

**Phân công.** Chỉ giao task cho người trong phạm vi `task.assign` của mình (`ASSIGN_OUT_OF_SCOPE`). Đổi người phụ trách / deadline / tiêu đề cần `task.assign`. Chuyên viên chỉ cập nhật trạng thái, tiến độ, ngày hoàn thành và mô tả của task được giao.

**Thu hồi tức thì.** Quyền được đọc lại từ DB ở mỗi request. Khoá hoặc vô hiệu hoá tài khoản sẽ thu hồi toàn bộ refresh token.

## 6. Phân tách nhiệm vụ (SoD): cặp vai trò không được gán cùng một người

| Vai trò A | Vai trò B |
|---|---|
| ADMIN | DIRECTOR |
| ADMIN | MANAGER |
| ADMIN | COMMITTEE |
| ADMIN | AUDITOR |
| AUDITOR | PURCHASER |
| AUDITOR | MANAGER |
| AUDITOR | TEAM_LEAD |
| AUDITOR | DIRECTOR |
| PURCHASER | COMMITTEE |
| REQUESTOR | COMMITTEE |
| ADMIN | COMMITTEE_VICE_CHAIR |
| ADMIN | COMMITTEE_CHAIR |
| ADMIN | PAYMENT_ADMIN |
| ADMIN | FINANCE |
| AUDITOR | PAYMENT_ADMIN |
| AUDITOR | COMMITTEE_VICE_CHAIR |
| AUDITOR | COMMITTEE_CHAIR |
| PURCHASER | COMMITTEE_VICE_CHAIR |
| PURCHASER | COMMITTEE_CHAIR |
| PURCHASER | PAYMENT_ADMIN |
| SUPER_ADMIN | AUDITOR |
| BUSINESS_ADMIN | AUDITOR |
| COMMITTEE | COMMITTEE_VICE_CHAIR |
| COMMITTEE | COMMITTEE_CHAIR |
| COMMITTEE_VICE_CHAIR | COMMITTEE_CHAIR |

Gán vai trò vi phạm bị từ chối với mã `SOD_CONFLICT` (API `POST/PATCH /users`).

## 7. Tài khoản demo (chỉ môi trường demo/test, dữ liệu mô phỏng)

| Tài khoản | Vai trò | Nhóm |
|---|---|---|
| director | DIRECTOR | — |
| manager | MANAGER | — |
| lead.it, lead.gen | TEAM_LEAD | PROC-IT, PROC-GEN |
| buyer1, buyer2 | PURCHASER | PROC-IT |
| buyer3, buyer4 | PURCHASER | PROC-GEN |
| admin | ADMIN | — |
| auditor, committee, finance, legal, requestor, contract.owner, guest | vai trò cùng tên | — |

Mật khẩu demo được đặt bằng biến `SEED_DEMO_PASSWORD` khi nạp dữ liệu, không lưu trong mã nguồn. Lệnh nạp dữ liệu demo bị từ chối khi `NODE_ENV=production`.

## 8. Đối chiếu với yêu cầu gốc

- Đủ 6 vai trò chuẩn (Director, Manager, Team Lead, Purchaser, Admin, Guest) và 6 vai trò tuỳ chỉnh (Auditor, Committee, Finance, Legal, Requestor, Contract Owner) theo Master Prompt mục 2.
- Phạm vi **DEPT** đã hỗ trợ trong engine nhưng chưa gán cho vai trò khởi tạo nào. Có thể dùng khi cần vai trò "Trưởng đơn vị yêu cầu".
- Giao diện chỉnh ma trận quyền và tạo vai trò mới (Custom Roles) qua UI chưa có trong bản 0.1.0. Hiện chỉnh qua seed/DB, có API đọc. **[Kế hoạch]** Giai đoạn 5.
