# RELEASE CHECKLIST

## PMO 28/11/2026 (Master Requirements Reconciliation)

- Nguồn sự thật duy nhất cho yêu cầu, task, rủi ro, quyết định, kiểm thử: `pmo/data/*.csv`. Sinh lại toàn bộ báo cáo: `python3 pmo/generate.py` (cần openpyxl, python-docx, matplotlib).
- Register: **251 yêu cầu** (1 Superseded), trong đó 55 yêu cầu Menu Restructuring `REQ-MN-001…055` (ID cũ R-080…R-133), 16 yêu cầu Verified. WBS 243 task, effort còn lại **811–1674 ngày công** (range, không phải deadline).
- Báo cáo: pmo/output/ (7 xlsx: Master_Requirements_Register, Project_Master_Tracker, Requirements_Traceability_Matrix, Development_Roadmap, Quality_Assurance_and_Test_Tracker, Risk_and_Issue_Register, Final_Release_Checklist; 2 docx: Project_Status_and_Execution_Plan, Master_Software_Description_and_System_Specification).
- Lỗi mở: 6 defect (1 High: DEF-002; DEF-001 đã sửa trên main 9b5c86d). Release checklist Must đạt 2/26. Mức hiện tại: **Development In Progress**, chưa Release Candidate.
- Câu hỏi chờ Calvin: 0 mục. Ngày 29/11 Calvin ủy quyền "làm theo khuyến nghị nếu hợp lý": chốt D-22…D-30 (xem `DECISION_LOG.md`). Còn chờ **dữ liệu/hành động** (không phải quyết định): Q-01 quy chế thẩm quyền, Q-11 KPI do Phòng Mua sắm xác nhận, hạ tầng/chứng thư/hộp thư/thông số tích hợp do CNTT/Vietbank cung cấp (BLK-001…009).
- Bản đầy đủ 28 tiêu chí (RC-01…RC-28) có trạng thái thật ở `Final_Release_Checklist.xlsx`. Logo VB đã chốt (DECISION_LOG D-13), không còn chờ logo chính thức; không cần Pháp chế xác nhận stamp (D-11).

Mức hiện tại: **Development In Progress**. Phân biệt: Development Complete → Release Candidate → UAT Accepted → Production Ready.

- [ ] Mọi yêu cầu P0 trong RTM đạt Verified/Completed (hiện: 7/35 test Verified)
- [ ] Không còn lỗi Critical/High mở (`ISSUE_REGISTER.md`: còn I-001…I-004 mức High)
- [ ] Backend và Flutter test đạt, ghi trong `TEST_REPORT.md`
- [ ] Docker E2E đạt với toàn bộ migration
- [ ] Không còn button không hoạt động, link hỏng, mock API, dữ liệu nghiệp vụ hard-code
- [ ] Bộ chuyển email thật được cấu hình và được phê duyệt
- [ ] Logo Vietbank chính thức đã thay; "Designed by Calvin Tran" còn ở Login/Footer/About
- [ ] npm audit, quét ZAP, kiểm thử tải/đồng thời có kết quả
- [ ] Backup/Restore và nâng cấp không mất dữ liệu đã thử
- [ ] Bộ cài Windows build và thử trên máy sạch (hiện Blocked)
- [ ] Android / iOS build và ký (hiện Blocked)
- [ ] Tài liệu: USER_MANUAL, INSTALLATION_GUIDE, test reports, danh sách dependency
- [ ] AI Copilot: provider được ATTT / Pháp chế / Tuân thủ duyệt, khoá API đặt trên máy chủ, KB mẫu được Phòng Mua sắm duyệt, red-team prompt injection có kết quả (nếu bật AI khi go-live; có thể go-live với AI tắt)
- [ ] UAT do người dùng thật xác nhận
- [ ] Administration Studio: ADR-001 (giữ Modular Monolith, tách theo Strangler) được Calvin / Kiến trúc Vietbank chấp thuận
- [ ] Administration Studio: UI Studio, Form Builder, Workflow canvas có widget test + E2E; luồng soạn › kiểm tra › phê duyệt thử bằng 3 người thật
- [ ] DB đã có dữ liệu: cấp quyền `config.*` cho vai trò cũ (I-009) trước khi bật Studio
- [ ] Ngưỡng NFR (docs/11 mục 4) được Vietbank chấp thuận và đo đạt
- [ ] Phê duyệt của Calvin trước khi triển khai Production
