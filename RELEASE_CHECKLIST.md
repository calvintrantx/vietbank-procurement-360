# RELEASE CHECKLIST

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
