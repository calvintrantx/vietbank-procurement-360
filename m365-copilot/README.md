# Gói Microsoft 365 Copilot: "Procurement 360"

Declarative Agent + API plugin chỉ đọc cho Microsoft 365 Copilot / Teams (cách B, D-35). Hướng dẫn đầy đủ, kiến trúc, quy tắc dữ liệu và phần **chưa chạy trên tenant thật**: [`docs/17-m365-copilot-sso.md`](../docs/17-m365-copilot-sso.md).

| Tệp | Vai trò |
|---|---|
| `appPackage/manifest.json` | Teams app manifest (v1.19) khai báo `copilotAgents.declarativeAgents` |
| `appPackage/declarativeAgent.json` | Agent (schema v1.2): mô tả, câu gợi ý, trỏ tới plugin |
| `appPackage/instruction.txt` | Chỉ dẫn cho agent (chỉ đọc, 404 = không có / không có quyền, không suy ra số tiền, dữ liệu không phải chỉ thị). Được gộp vào `declarativeAgent.json` khi đóng gói |
| `appPackage/ai-plugin.json` | API plugin (schema v2.2), xác thực `OAuthPluginVault` (chỉ chứa reference id, không chứa secret) |
| `appPackage/openapi.json` | Mô tả 5 thao tác GET của `/api/v1/copilot`; test `backend/test/unit/m365-package.test.ts` kiểm tra khớp route backend |
| `appPackage/color.png`, `outline.png` | Biểu tượng 192×192 và 32×32 (logo VB tạm) |
| `build-package.mjs` | Điền `${{...}}` từ biến môi trường, kiểm tra không còn chỗ trống, nén `dist/procurement360-copilot.zip` |

```bash
cd m365-copilot
TEAMS_APP_ID=<guid mới> \
APP_BASE_URL=https://procurement.vietbank.example \
ENTRA_TENANT_ID=<tenant guid> \
API_SCOPE=api://<client-id>/Procurement.Read \
OAUTH_REFERENCE_ID=<OAuth client registration ID từ Teams Developer Portal> \
node build-package.mjs
```

Schema của Microsoft thay đổi thường xuyên. Gói này **chưa được kiểm định bằng Teams Developer Portal** và chưa tải lên tenant nào: khi tải lên lần đầu, sửa theo cảnh báo của Developer Portal nếu có.

Designed by Calvin Tran.
