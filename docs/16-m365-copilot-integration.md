# 16. Thiết kế: kết nối Microsoft 365 Copilot với VIETBANK PROCUREMENT 360

Trạng thái: **hướng đã chốt** (Calvin, 05/12/2026, DECISION_LOG D-23: tạm dùng Microsoft Copilot cùng LLM mã nguồn mở nội bộ). **Chưa có code.** Viết ngày 01/12/2026. Các điểm về sản phẩm Microsoft (tên tính năng, định dạng manifest, yêu cầu license) lấy theo hiểu biết chung về nền tảng mở rộng Microsoft 365 Copilot. **Cần đối chiếu tài liệu Microsoft hiện hành và tenant thật của Vietbank khi triển khai.**

## 1. Tóm tắt khuyến nghị

- Có hai cách để "kết nối với Copilot". Chúng khác nhau về chiều dữ liệu:
  - **A. App dùng model của Microsoft (Azure OpenAI):** đã hỗ trợ sẵn (`azure_openai`). Người dùng hỏi trong app, app gọi Azure OpenAI. Không cần làm thêm.
  - **B. Người dùng hỏi trong Microsoft 365 Copilot / Teams, Copilot lấy dữ liệu từ app:** đây là phần cần làm. Thiết kế dưới đây dành cho cách B.
- Với cách B, em khuyến nghị **Declarative Agent + API plugin**: Copilot gọi API của app theo thời gian thực, bằng chính tài khoản Entra ID của người hỏi. Dữ liệu không bị sao chép sang Microsoft 365 trước.
- **Không khuyến nghị Copilot connector (Graph connector) cho dữ liệu nghiệp vụ.** Cách này đẩy bản sao dữ liệu PR, hợp đồng, giá vào chỉ mục Microsoft Graph. Rủi ro lệch quyền và lưu trữ ngoài hệ thống là cao. Chỉ cân nhắc cho tài liệu hướng dẫn công khai nội bộ (KB mức PUBLIC/INTERNAL).
- Giai đoạn đầu **chỉ đọc**: tra trạng thái PR, việc của tôi, hạn SLA, KB. Không có thao tác ghi từ Copilot. Mọi thao tác vẫn làm trong app qua liên kết sâu (deep link).

## 2. Điều kiện tiên quyết (Vietbank quyết định)

| # | Điều kiện | Ghi chú |
|---|---|---|
| 1 | Tenant Microsoft 365 của Vietbank có license Microsoft 365 Copilot cho người dùng mục tiêu | Không có license thì cách B không chạy |
| 2 | ATTT duyệt luồng dữ liệu: câu trả lời từ app đi vào Microsoft 365 Copilot (dịch vụ đám mây của Microsoft) | Áp dụng cùng quy tắc với provider bên ngoài: chỉ tối đa mức dữ liệu được duyệt, RESTRICTED luôn bị chặn |
| 3 | **API của app phải truy cập được từ hạ tầng Microsoft** (Copilot gọi plugin từ đám mây) | Đây là thay đổi kiến trúc lớn nhất: hiện app chạy on-prem, mạng nội bộ. Cần API Gateway / WAF ở DMZ chỉ mở các endpoint của plugin. Phương án mạng cụ thể do CNTT/ATTT chọn |
| 4 | Quản trị Entra ID tạo App Registration và cấp quyền | Một app cho đăng nhập SSO và một scope cho plugin (hoặc chung một app) |
| 5 | Pháp chế / Tuân thủ xác nhận điều khoản xử lý dữ liệu của Microsoft (lưu log, vùng dữ liệu, không dùng để huấn luyện) | Số hiệu phê duyệt lưu trong cấu hình như provider AI |

## 3. Kiến trúc đề xuất

```
Người dùng (Teams / M365 Copilot)
   │ hỏi: "PR-2026-0012 đang ở bước nào?"
   ▼
Microsoft 365 Copilot ── Declarative Agent "Vietbank Procurement" (manifest + hướng dẫn + API plugin)
   │ OAuth 2.0, token Entra ID của CHÍNH người hỏi (không dùng tài khoản dịch vụ)
   ▼
API Gateway / WAF (DMZ) ── chỉ mở /api/v1/copilot/*
   ▼
VBP360 API: xác thực token Entra ▸ ánh xạ sang user nội bộ ▸ RBAC + phạm vi (prAccessCond / taskAccessCond)
   ▸ lọc theo mức dữ liệu cho phép ▸ ghi audit + ai_requests (kênh M365_COPILOT)
```

Nguyên tắc giữ nguyên từ AI Copilot hiện tại:
- Mọi lời gọi chạy dưới Principal của người hỏi. Bản ghi ngoài phạm vi trả 404.
- Chỉ trả trường cần thiết. Tiền và dữ liệu tài chính chỉ trả khi người hỏi có quyền tài chính **và** mức dữ liệu cho phép với kênh Copilot (mặc định: không trả số tiền).
- Nội dung dữ liệu là không tin cậy: không trả văn bản tự do dài (bình luận, mô tả) nếu chưa qua bộ lọc injection / PII hiện có.
- Không có endpoint phê duyệt, thanh toán, chọn NCC, đổi quyền.

## 4. Phạm vi thay đổi trong app

| Hạng mục | Nội dung | Ghi chú |
|---|---|---|
| SSO Entra ID (OIDC) | Đăng nhập app bằng Entra ID, ánh xạ người dùng theo `oid` (lưu cột mới) và email đã xác minh; tài khoản chưa ánh xạ bị từ chối, không tự tạo | Giải quyết luôn yêu cầu SSO của dự án (R-069). Migration mới, không sửa migration cũ |
| Xác thực token plugin | Endpoint `/api/v1/copilot/*` nhận access token Entra: kiểm chữ ký theo JWKS, `iss`, `aud`, `tid` = tenant Vietbank, `scp`, hạn | Không chấp nhận token của tenant khác. Không dùng JWT nội bộ cho kênh này |
| API chỉ đọc cho plugin | `GET /copilot/prs/search`, `GET /copilot/prs/{code}` (trạng thái, bước, PIC, hạn SLA), `GET /copilot/my-tasks`, `GET /copilot/kb/search` | Tái dùng service và điều kiện phạm vi hiện có. Mỗi kết quả kèm deep link về app |
| Cấu hình | Tính năng `M365_COPILOT` trong AI settings, mặc định tắt; mức dữ liệu tối đa riêng cho kênh; danh sách vai trò được dùng | Theo quy tắc Low-code (CONFIG_KINDS + validate + test) |
| Giám sát | Ghi `ai_requests` với kênh `M365_COPILOT` (metadata, không lưu nội dung); audit cho truy cập bản ghi nhạy cảm; rate limit theo người dùng | Hiện trong màn hình Giám sát AI |
| Gói plugin | OpenAPI rút gọn của các endpoint trên, plugin manifest, declarative agent manifest (hướng dẫn tiếng Việt / Anh), biểu tượng | Phát hành qua Teams Admin Center của Vietbank |

## 5. Lộ trình và kiểm thử

| Giai đoạn | Việc | Kiểm thử | Phụ thuộc |
|---|---|---|---|
| C1 | SSO Entra ID cho app (OIDC), ánh xạ tài khoản | API test với IdP giả lập (ký JWKS cục bộ): đúng tenant, sai tenant, sai aud, hết hạn, user chưa ánh xạ | Không cần tenant thật để code; cần tenant để nghiệm thu |
| C2 | API `/copilot/*` chỉ đọc + lọc mức dữ liệu + log | API test RBAC: người ngoài phạm vi nhận 404, không thấy tiền khi không có quyền, RESTRICTED luôn bị chặn | C1 |
| C3 | Gói plugin + declarative agent, thử trên tenant thử nghiệm | Nghiệm thu thủ công trong Teams với 3 vai trò (Purchaser, Manager, Guest) | Điều kiện 1–5 ở mục 2 |
| C4 (tuỳ chọn) | Đề xuất hành động từ Copilot: chỉ tạo bản đề xuất, người dùng xác nhận trong app | Như test đề xuất hành động hiện có | Duyệt riêng của ATTT |

Ước lượng công sức (chưa có tenant): C1 + C2 khoảng 1–2 vòng làm việc. C3 phụ thuộc thời gian Vietbank chuẩn bị tenant, Entra và mạng DMZ.

## 6. Rủi ro chính

- **Mở API ra ngoài mạng nội bộ** (điều kiện 3): tăng bề mặt tấn công. Giảm thiểu: chỉ mở `/copilot/*`, WAF, giới hạn IP nguồn của Microsoft (nếu Microsoft công bố), mTLS hoặc private connectivity nếu có, pentest trước Go-live.
- **Dữ liệu ra khỏi Vietbank** qua câu trả lời của Copilot: giới hạn mức dữ liệu theo kênh, mặc định không trả số tiền và giá.
- **Lệch danh tính**: người dùng Entra bị khoá nhưng vẫn còn trong app, hoặc ngược lại. Kiểm tra trạng thái cả hai phía ở mỗi lần gọi.
- **Phụ thuộc thay đổi sản phẩm Microsoft**: định dạng manifest và chính sách có thể đổi. Tách gói plugin khỏi lõi app để cập nhật độc lập.

## 7. Cần anh / Vietbank chốt

1. ~~Có đi theo cách B không?~~ Đã chốt dùng Microsoft Copilot (D-23). Còn cần xác nhận: cách B (Copilot trong Teams đọc dữ liệu app) hay chỉ cách A (Azure OpenAI làm model trong app, đã có).
2. Đồng ý giai đoạn đầu chỉ đọc, không trả số tiền?
3. Có làm trước C1 (SSO Entra ID) ngay không? Phần này có ích cả khi không dùng Copilot và code được mà chưa cần tenant thật.
