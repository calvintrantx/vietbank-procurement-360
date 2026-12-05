# Báo cáo kiểm thử: Microsoft 365 Copilot (cách B) + đăng nhập Microsoft Entra ID

- **Ngày chạy:** 05/12/2026, nhánh `feature/m365-copilot` (từ main `ae86a88`)
- **Môi trường:** Linux, Node 22, PostgreSQL 16 cục bộ, Flutter 3.50. Dữ liệu demo giả lập.
- **IdP:** máy chủ HTTP giả lập Entra ID chạy trong test (`backend/test/fake-idp.ts`): discovery v2.0, JWKS (khoá RSA sinh mỗi lần chạy), token endpoint kiểm client secret, redirect URI và PKCE. **Không phải tenant Microsoft thật.**
- **Nguyên tắc:** chỉ ghi "Đạt" cho test đã chạy lần này.

| Bộ kiểm thử | Lệnh | Kết quả |
|---|---|---|
| SSO + API Copilot với IdP giả lập | `npx vitest run test/api/sso-copilot.test.ts` | **16/16 đạt** |
| Gói Declarative Agent / plugin khớp route backend | `SKIP_DB_SETUP=true npx vitest run test/unit/m365-package.test.ts` | **3/3 đạt** |
| Toàn bộ backend (hồi quy) | `npm run typecheck && npm test` | `tsc` sạch; **357/357 đạt** (35 file) |
| Flutter (thêm `test/sso_test.dart` 2 test) | `flutter analyze && flutter test` | Không có vấn đề; **70/70 đạt** |
| Đóng gói app Copilot với giá trị mẫu | `node m365-copilot/build-package.mjs` (biến mẫu) | Tạo zip 6 tệp; thiếu biến thì dừng với mã 1 |

Nội dung `sso-copilot.test.ts`:

- Cấu hình: bật khi đủ `ENTRA_*`; thiếu một biến, tenant không phải GUID, authority http ở production đều từ chối khởi động; tắt thì `/auth/sso/*` và `/copilot/*` trả 404.
- Luồng SSO đầy đủ: URL authorize có `code_challenge_method=S256`; backend đổi code bằng client secret + PKCE verifier (secret không xuất hiện trong URL trả về trình duyệt); liên kết lần đầu theo email (không phân biệt hoa thường), audit `auth.sso_linked` + `auth.login_success {method: sso_entra}`; vé dùng lần 2 bị từ chối; refresh giữ `auth_method = sso_entra`.
- Lần sau ánh xạ theo `oid`; state không dùng lại được.
- Từ chối: id_token tenant khác (`WRONG_TENANT`), nonce sai (`NONCE_MISMATCH`), PKCE sai (`IDP_CODE_REJECTED`), email không có tài khoản, SUPER_ADMIN, tài khoản vô hiệu, email đã liên kết với oid khác. Các lần thất bại không liên kết nhầm tài khoản.
- Phiên SSO không bị chặn bởi cờ bắt buộc đổi mật khẩu; đăng nhập mật khẩu cùng tài khoản vẫn bị chặn.
- API Copilot: tính năng `M365_COPILOT` tắt thì 403 + dòng `ai_requests` `DISABLED`; token thiếu / sai chữ ký / sai audience / sai tenant / hết hạn / thiếu scope / token ứng dụng / sai issuer đều 401 với mã kiểm tra; nhận issuer v1 `sts.windows.net`; tài khoản chưa liên kết 403; SUPER_ADMIN 403.
- RBAC: PR buyer1 xem được nhưng buyer3 (nhóm khác) không xem được trong ứng dụng thì Copilot cũng trả 404 cho buyer3; hồ sơ mật manager xem được trong ứng dụng vẫn 404 qua Copilot và không có trong danh sách; không có khoá JSON chứa số tiền; ký tự `%` được escape; audit `copilot.pr_viewed`.
- Công việc của tôi: chỉ việc giao cho chính người dùng, không có việc thuộc hồ sơ mật, số lượng khớp truy vấn DB.
- KB chỉ trả bài PUBLIC / INTERNAL. `allowed_roles` chặn vai trò ngoài danh sách. POST / PATCH tới `/copilot/*` trả 404 (không có route ghi).
- Mỗi lượt gọi ghi `ai_requests` mode `NONE`; lượt gọi Copilot không tính vào quota chat trong ứng dụng.

## Lỗi phát hiện khi kiểm thử và đã sửa

- Lượt gọi Copilot ghi `ai_requests` làm cạn quota chat theo phút của cùng người dùng (9 test AI khác trả 429 khi chạy cả bộ). Sửa: `checkQuota` bỏ qua feature `M365_COPILOT` (API Copilot có giới hạn riêng 60 lượt / phút / người dùng); thêm test hồi quy (đã xác nhận test này hỏng khi bỏ bản sửa).
- Tài khoản SUPER_ADMIN tạo trong test làm hỏng kiểm tra "seed không có SUPER_ADMIN" của `break-glass.test.ts`. Sửa: dọn vai trò trong `afterAll`.

## Chưa kiểm thử

- Đăng nhập với Microsoft Entra ID thật (app registration, consent, Conditional Access, MFA của Microsoft).
- Microsoft 365 Copilot / Teams gọi API thật; chất lượng câu trả lời của Copilot.
- Kiểm định gói bằng Teams Developer Portal (schema manifest v1.19, declarative agent v1.2, plugin v2.2).
- E2E trình duyệt: bấm nút "Đăng nhập bằng Microsoft" và màn hình `#/sso` (chỉ có widget test và test API).
