# 17. Microsoft 365 Copilot (cách B) và đăng nhập Microsoft Entra ID

Trạng thái: **đã có code, đã kiểm thử với IdP giả lập. Chưa chạy trên tenant Microsoft 365 thật của Vietbank.**
**Phê duyệt 06/12/2026 (Calvin, DECISION_LOG D-36):** duyệt hướng dùng AI (LLM tự host nội bộ + Microsoft 365 Copilot), mua license M365 Copilot và đầu tư máy chủ GPU. Checklist triển khai cho IT và cấu hình GPU khuyến nghị: Claude Doc "Checklist triển khai AI thật: LLM nội bộ + Microsoft 365 Copilot" (https://claude.ai/artifact/VgnRbZkZuZ2bkfJ3kRuuPp). Vẫn cần ATTT / Pháp chế duyệt luồng dữ liệu trước khi bật cho người dùng.

Căn cứ: quyết định D-35 (Calvin, 05/12/2026: tạm dùng LLM mã nguồn mở nội bộ và Microsoft Copilot). Ngày 05/12 Calvin giao Claude tự quyết phương án; đã chọn **cách B**: nhân viên hỏi trong Teams / Microsoft 365 Copilot, Copilot đọc dữ liệu ứng dụng qua API plugin chỉ đọc. Adapter Azure OpenAI trong ứng dụng (cách A) giữ làm dự phòng. Lý do chọn và so sánh hai cách: `docs/16-m365-copilot-integration.md` (PR #12).

## 0. Đã chạy / chưa chạy

| Hạng mục | Trạng thái | Bằng chứng |
|---|---|---|
| SSO Entra ID (OIDC Authorization Code + PKCE), song song đăng nhập mật khẩu | Đã chạy với IdP giả lập | `backend/test/api/sso-copilot.test.ts` (IdP giả lập `backend/test/fake-idp.ts`) |
| Xác minh token: chữ ký JWKS, tenant, audience, issuer v1/v2, nonce, hạn, scope, chặn token ứng dụng | Đã chạy với IdP giả lập | như trên |
| API `/api/v1/copilot/*` chỉ đọc, RBAC theo người dùng, 404 ngoài phạm vi, không trả tiền / hồ sơ mật, audit + `ai_requests` | Đã chạy (PostgreSQL thật, token do IdP giả lập ký) | như trên |
| Gói Declarative Agent + API plugin khớp route backend | Đã kiểm tra nhất quán nội bộ | `backend/test/unit/m365-package.test.ts`, `node m365-copilot/build-package.mjs` |
| Nút "Đăng nhập bằng Microsoft" + màn hình `#/sso` trên Web | `flutter analyze` sạch, `flutter test` đạt; **chưa bấm thử qua trình duyệt với Entra** | |
| Đăng nhập với Entra ID thật, consent, Conditional Access, MFA của Microsoft | **Chưa chạy** | Cần tenant + app registration của Vietbank |
| Microsoft 365 Copilot / Teams gọi API thật | **Chưa chạy** | Cần license Copilot, API công khai qua DMZ, tải gói lên tenant |
| Schema gói (manifest v1.19, declarative agent v1.2, plugin v2.2) | **Chưa kiểm định bằng Teams Developer Portal** | Microsoft đổi schema thường xuyên: kiểm lại khi tải lên |

## 1. Kiến trúc

```
Người dùng (Teams / M365 Copilot)
   │ hỏi: "PR-2026-0012 đang ở bước nào?"
   ▼
Microsoft 365 Copilot ── Declarative Agent "Procurement 360" (instruction + API plugin)
   │ OAuth plugin vault: lấy access token Entra UỶ QUYỀN của chính người dùng (scope Procurement.Read)
   ▼ HTTPS (DMZ, chỉ mở /api/v1/copilot/*)
API Vietbank Procurement 360  /api/v1/copilot/*
   │ 1. xác minh token (JWKS tenant, iss, aud, tid, scp, hạn)
   │ 2. tìm tài khoản theo users.entra_oid (đã liên kết)
   │ 3. nạp lại quyền từ DB; kiểm tra AI bật + tính năng M365_COPILOT + ai.use + allowed_roles
   │ 4. truy vấn với prAccessCond / taskAccessCond (như ứng dụng), bỏ hồ sơ mật, không chọn cột tiền
   │ 5. ghi ai_requests (feature M365_COPILOT, mode NONE); xem chi tiết PR ghi audit copilot.pr_viewed
   ▼
PostgreSQL
```

Mô hình ngôn ngữ chạy trong dịch vụ Microsoft 365 Copilot (không phải trong ứng dụng). Ứng dụng không gửi dữ liệu chủ động: Copilot chỉ nhận đúng phần dữ liệu người dùng đã được phép xem, đã lọc theo quy tắc ở mục 3.

## 2. Đăng nhập Microsoft (SSO)

- `GET /api/v1/auth/sso/config`: màn hình đăng nhập hỏi có hiện nút không (không lộ tenant / client id).
- `GET /api/v1/auth/sso/entra/start`: tạo `state`, `nonce`, PKCE verifier (lưu hash state, hết hạn 10 phút), chuyển tới Entra.
- `GET /api/v1/auth/sso/entra/callback`: xoá state (dùng một lần), đổi code bằng client secret + PKCE verifier (server-to-server), xác minh `id_token`, ánh xạ tài khoản, tạo vé một lần (60 giây, lưu hash), chuyển về `APP_BASE_URL/#/sso?ticket=...`.
- `POST /api/v1/auth/sso/exchange {ticket}`: trả access / refresh token giống `/auth/login`. Phiên ghi `refresh_tokens.auth_method = 'sso_entra'`, access token có `amr: ["sso_entra"]`.
- Lỗi chuyển về `#/login?sso_error=<MÃ>`; màn hình đăng nhập hiển thị thông báo vi/en. Mỗi lần thất bại ghi audit `auth.sso_failed` (lý do, bước kiểm tra hỏng).

Quy tắc ánh xạ tài khoản:

1. Theo `users.entra_oid` (object id, bất biến trong tenant).
2. Chưa liên kết và `SSO_ENTRA_AUTO_LINK_EMAIL=true`: tìm tài khoản có cùng email / UPN (chữ thường), chưa liên kết oid khác. Liên kết lần đầu ghi audit `auth.sso_linked`.
3. **Không tự tạo tài khoản.** Người dùng phải được Admin tạo trước và phân quyền trong ứng dụng (vai trò, phạm vi dữ liệu vẫn do ứng dụng quản lý, không lấy từ Entra group).
4. Tài khoản bị khoá / vô hiệu: từ chối.
5. **SUPER_ADMIN không được đăng nhập SSO** (D-22: tài khoản break-glass chỉ đăng nhập cục bộ + TOTP). Nếu vai trò đổi thành SUPER_ADMIN sau khi đăng nhập SSO, refresh token và access token SSO đều bị từ chối.
6. Phiên SSO không bị chặn bởi cờ "bắt buộc đổi mật khẩu" (không dùng mật khẩu ứng dụng). Đăng nhập mật khẩu của cùng tài khoản vẫn bị chặn như cũ.

## 3. API cho Copilot (`/api/v1/copilot`, chỉ GET)

| Operation | Đường dẫn | Dữ liệu trả |
|---|---|---|
| `getMe` | `/me` | username, họ tên, vai trò |
| `searchPurchaseRequests` | `/prs?q=&status=&overdue=&mine=&limit=` | mã, tiêu đề, trạng thái, ưu tiên, phòng ban, PIC, hạn, số ngày còn lại, tiến độ, link |
| `getPurchaseRequest` | `/prs/{code}` | như trên + người yêu cầu, PIC dự phòng, loại mua sắm, ngày cần hàng, lý do chậm (≤ 300 ký tự), công việc đang mở |
| `listMyTasks` | `/my-tasks?status=open&limit=` | công việc giao cho chính người dùng |
| `searchKnowledgeBase` | `/kb/search?q=&lang=` | bài hướng dẫn mức PUBLIC / INTERNAL |

Giới hạn dữ liệu (cố định trong code, không cấu hình được để tránh mở nhầm):

- Không trả bất kỳ số tiền nào (ngân sách, giá trị, đơn giá, tỷ giá).
- Không trả hồ sơ mật (`is_confidential`) và công việc thuộc hồ sơ mật, kể cả khi người dùng có quyền xem trong ứng dụng.
- Knowledge Base chỉ PUBLIC / INTERNAL.
- Ngoài phạm vi quyền: 404, không lộ sự tồn tại.
- Không có endpoint ghi. Mọi thao tác (tạo, duyệt, ký, chọn nhà cung cấp, thanh toán) làm trong ứng dụng; Copilot chỉ đưa đường dẫn.
- Giới hạn 60 request / phút / người dùng (theo token, không theo IP vì Copilot gọi từ dải IP chung của Microsoft).

Bật / tắt: Admin AI (màn hình Quản trị AI) bật AI + tính năng **M365_COPILOT**; có thể giới hạn vai trò bằng `allowed_roles`. Tắt thì Copilot nhận 403 `COPILOT_DISABLED` và có dòng `ai_requests` trạng thái `DISABLED`. Mặc định tắt.

## 4. Thiết lập trên tenant Vietbank (chưa làm)

Cần trước: license Microsoft 365 Copilot cho người dùng thí điểm; ATTT / Pháp chế / Tuân thủ duyệt luồng dữ liệu ở mục 1 và 3; API công khai HTTPS qua DMZ (chỉ mở `/api/v1/copilot/*` và `/api/v1/auth/sso/*`).

1. **App registration "Procurement 360"** (single tenant):
   - Redirect URI (Web): `https://<APP_BASE_URL>/api/v1/auth/sso/entra/callback`.
   - Certificates & secrets: tạo client secret, đưa vào `ENTRA_CLIENT_SECRET` trên máy chủ (không gửi qua email / chat).
   - Token configuration: thêm optional claim `email` cho id_token (giúp liên kết lần đầu).
   - Expose an API: Application ID URI `api://<client-id>`, scope `Procurement.Read` (Admins and users, hoặc chỉ admin consent theo chính sách).
   - Authorized client applications / redirect của OAuth vault Copilot theo hướng dẫn hiện hành của Microsoft (Teams Developer Portal hiển thị redirect URI cần thêm).
2. Biến môi trường máy chủ: `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `ENTRA_API_AUDIENCE=api://<client-id>` (và GUID client id nếu token v1 dùng aud là GUID: `ENTRA_API_AUDIENCE=api://<client-id>,<client-id>`), `ENTRA_COPILOT_SCOPE=Procurement.Read`. Xem `docs/07-deployment.md` mục 4.
3. Kiểm tra SSO trên Web: bấm "Đăng nhập bằng Microsoft" bằng một tài khoản thí điểm đã có trong ứng dụng; xem audit `auth.sso_linked`, `auth.login_success`.
4. **Teams Developer Portal › Tools › OAuth client registration**: authorization `https://login.microsoftonline.com/<tenant>/oauth2/v2.0/authorize`, token `.../token`, scope `api://<client-id>/Procurement.Read`, client id / secret của app registration (có thể dùng app registration riêng cho plugin). Lấy **OAuth client registration ID**.
5. Đóng gói: `cd m365-copilot && TEAMS_APP_ID=<guid mới> APP_BASE_URL=https://... ENTRA_TENANT_ID=... API_SCOPE=api://<client-id>/Procurement.Read OAUTH_REFERENCE_ID=<id bước 4> node build-package.mjs` ⇒ `dist/procurement360-copilot.zip`.
6. Tải gói lên Teams Admin Center (hoặc Developer Portal để thử), chỉ phát hành cho nhóm thí điểm. Admin AI bật M365_COPILOT, giới hạn `allowed_roles` cho nhóm thí điểm.
7. Nghiệm thu: hỏi 10 câu mẫu (việc của tôi, PR quá hạn, trạng thái PR, quy trình); thử với người không có quyền để thấy 404; kiểm tra `ai_requests` và audit.

## 5. Rủi ro còn mở

- Prompt injection qua dữ liệu người dùng nhập (tiêu đề PR, lý do chậm): đã khai báo trong instruction và `description_for_model` rằng giá trị trường là dữ liệu, nhưng LLM của Microsoft không do ứng dụng kiểm soát. Rủi ro thấp vì API chỉ đọc và chỉ trả dữ liệu người dùng đã được xem.
- Dữ liệu INTERNAL (tên người, tiến độ) đi qua dịch vụ Microsoft 365: cần ATTT xác nhận phạm vi dữ liệu này được phép với hợp đồng Microsoft của Vietbank.
- Liên kết theo email lần đầu: nếu Vietbank muốn chặt hơn, đặt `SSO_ENTRA_AUTO_LINK_EMAIL=false` và liên kết thủ công (cần thêm màn hình Admin, chưa làm).
- Chưa có màn hình Admin xem / gỡ liên kết `entra_oid`. Tạm thời gỡ bằng SQL có kiểm soát.
