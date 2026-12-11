# SECURITY REVIEW

Cập nhật 28/11/2026 bởi rà soát PMO/QA. Đây là rà soát nội bộ dựa trên mã nguồn và test tự động, **không phải** pentest hay đánh giá ATTT độc lập. Nguồn dữ liệu: `pmo/data/requirements.csv` (nhóm H), `pmo/data/risks.csv`.

## Kiểm soát đã có và bằng chứng

| Kiểm soát | Vị trí | Bằng chứng |
|---|---|---|
| Truy vấn tham số hoá, whitelist cột sắp xếp | `SqlParams`, các `service.ts` | Quy tắc CLAUDE.md 2; security.test đạt (main 836250d, 232/232) |
| Phạm vi dữ liệu trả 404 (chống IDOR/BOLA) | `backend/src/core/rbac/policy.ts` | API test 403/404 cho từng module đã làm |
| Audit trong cùng transaction, chuỗi hash, trigger chặn sửa/xoá | `backend/src/core/audit.ts` | audit test đạt |
| Maker-Checker, SoD (SUPER_ADMIN không đi cùng AUDITOR) | `catalog.ts`, `pr/approval.ts` | approval-matrix.test đạt |
| Admin không đọc hồ sơ / tài chính / phê duyệt | `catalog.ts` | rbac test đạt |
| Không hard-code secret | `backend/src/config.ts` | Rà soát mã; không có `.env` trong repo |
| Helmet, CORS, rate limit đăng nhập 10/phút/IP, validation schema | `src/app.ts` | security.test đạt |
| MFA TOTP, secret mã hoá AES-256 | module auth | auth test đạt |
| Watermark động, redaction, link chia sẻ có hạn | `modules/documents/security.ts` (migration 013) | documents test đạt; chưa thử trên mọi nền tảng |
| Dependency audit | `npm audit --omit=dev` | 0 lỗ hổng (chạy lại 28/11) |
| AI tắt mặc định, chỉ truy xuất, không tự phê duyệt | nhánh feature/ai-copilot (PR #2) | 262/262 đạt trên nhánh; chưa merge |

## Lỗ hổng và việc còn lại (chưa đạt)

| ID | Mức | Nội dung | Việc cần làm |
|---|---|---|---|
| RSK-005 | High | Chưa pentest, DAST/ZAP, quét container | Chạy ZAP trên stack Docker; pentest độc lập trước Production |
| REQ-SE-017 / BLK-001 | Critical | Chưa có TLS vì chưa có máy chủ | Cấp máy chủ UAT + chứng chỉ nội bộ (Q-05) |
| REQ-SE-019 / DEF-004 | Medium | Token chỉ giữ trong bộ nhớ; chưa HttpOnly cookie (Web), Keychain/Keystore (mobile) | Thiết kế lưu phiên an toàn theo nền tảng |
| RSK-004 | High | SUPER_ADMIN toàn quyền mâu thuẫn nguyên tắc Admin không đọc hồ sơ mật | Calvin quyết định (Q-02): giới hạn hoặc bắt buộc MFA + giám sát |
| RSK-007 / REQ-SE-026 | Critical | Chưa có Backup/Restore, DR | Script backup + thử khôi phục trên UAT |
| RSK-010 | Medium | Quét mã độc chỉ cơ bản, ClamAV chưa thử | Bật `CLAMAV_HOST`, thử EICAR thật |
| DEF-005 | Medium | Rate limit và job nền trong bộ nhớ từng instance | Chuyển sang lưu chung khi chạy nhiều instance |
| DEF-006 | Medium | DB đã triển khai không tự nhận quyền mới khi nâng cấp | Migration đồng bộ quyền |
| RSK-REMEMBER-PWD | Medium | Ô "Ghi nhớ mật khẩu" (0.2.2): ai dùng được tài khoản Windows / điện thoại đã mở khoá thì đăng nhập được app; mã độc chạy dưới tài khoản người dùng có thể đọc kho bí mật. MFA (nếu bật) vẫn hỏi OTP. | Đã giảm thiểu: chỉ kho an toàn hệ điều hành (không lưu tệp thường, không lưu trên máy chủ), hết hạn 30 ngày, xoá khi bỏ tick / đổi mật khẩu / sai mật khẩu, không có trên Web, Admin tắt được qua Maker-Checker hoặc `.env`. ATTT Vietbank cần quyết định bật hay tắt cho Production; khuyến nghị tắt với máy dùng chung và tài khoản có quyền phê duyệt. |
| RSK-DEMO-PWD | High (chấp nhận cho môi trường thử) | Mật khẩu mặc định của tài khoản demo đổi thành `demo123456789` (0.2.3) theo yêu cầu của Calvin ngày 10/12/2026 để team mua sắm đăng nhập thử dễ: không có chữ hoa / ký tự đặc biệt, dễ đoán, giống nhau cho mọi tài khoản demo (kể cả tài khoản demo có quyền Admin / Director). | **Rủi ro đã được Calvin chấp nhận cho môi trường thử nghiệm.** Giới hạn: chỉ tài khoản email `@demo.vbp360.local`, chỉ khi nạp / đặt lại dữ liệu demo, bị từ chối khi `NODE_ENV=production`; tài khoản thật vẫn theo chính sách đầy đủ. **Bắt buộc trước go-live:** xoá hoặc khoá toàn bộ tài khoản demo (hoặc đổi mật khẩu mạnh), không cài dữ liệu demo lên máy chủ thật. |
| RSK-LAN-DISCOVERY | Low | Nút "Tìm máy chủ" (0.2.3): máy chủ trả lời gói UDP broadcast trong LAN (cổng 47360) nên ai trong cùng mạng cũng biết có máy chủ, tên máy và phiên bản. | Chỉ trả tên + phiên bản + cổng (không dữ liệu nghiệp vụ), chỉ trả lời đúng gói dò, giới hạn 20 trả lời/giây chống khuếch đại; app kiểm tra lại bằng `/health` trước khi hiện. Tắt bằng `DISCOVERY_ENABLED=false` (.env) hoặc `network.discovery_enabled=false` (Maker-Checker). Khuyến nghị tắt trên máy chủ Production nếu ATTT không muốn quảng bá. |
| REQ-SE-003 | — | SSO/LDAP/AD chưa có | Chờ thông tin hệ thống đích (Q-15) |
| REQ-MN-052 | — | Đặc tả Menu yêu cầu quyền Print/Download/Share/Export/Configure tách riêng và đồng nhất trên mọi nền tảng, API, Dashboard, Report, AI | Thread Tái cấu trúc menu; kiểm thử AT-MN-33 |
| REQ-MN-017 / 018 | — | RFx không lộ ngân sách nội bộ và danh sách Vendor cạnh tranh | Test tự động khi làm RFx mới |

## Kết luận

Không phát hiện lỗi Critical trong mã đã rà soát, nhưng **chưa đủ điều kiện Release**: còn 1 defect High (DEF-002; DEF-001 đã sửa 9b5c86d), chưa có TLS, backup/DR, pentest. Không tuyên bố an toàn cho Production khi các mục trên chưa đóng.
