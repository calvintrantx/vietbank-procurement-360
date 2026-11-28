# PLATFORM COMPATIBILITY – VIETBANK PROCUREMENT 360

> Tệp sinh tự động bởi `pmo/generate.py` từ `pmo/data/*.csv` (v2.1, 28/11/2026). Không sửa tay: sửa CSV rồi chạy lại.


Không tuyên bố nền tảng hoạt động khi chưa build và kiểm thử thực tế.

| Platform | Build Status | Installation Status | Functional Test | Security Test | Performance Test | Known Issues | Blocker | Release Readiness | Evidence |
|---|---|---|---|---|---|---|---|---|---|
| Windows 10/11 | Built (Flutter Windows + Inno Setup trên máy Calvin; chưa ký) | Bản v0.2 cài và đăng nhập thành công; bản build mới nhất chưa cài thử | Partial: đăng nhập; chưa chạy bộ chức năng | Not Started | Not Started | Bản mới chưa cài thử; chưa thử gỡ cài/nâng cấp; chưa có auto-update | Chứng thư ký mã; máy chủ API thật | Not Ready | Thread Build Windows 28/11; ERP_Procurement_Setup*.exe trong thư mục dự án; PR #1 CI xanh |
| Web | Built (flutter build web, CI xanh; Docker nginx) | Docker trên môi trường cloud thử; chưa triển khai máy chủ thật | Partial: Chromium, nhiều màn chỉ đọc; E2E 18/18 (GĐ1) | Partial: CSP thật qua nginx; chưa ZAP | Not Started | Chỉ thử Chromium; chưa HTTPS; luồng ghi chưa đủ | Máy chủ, tên miền, chứng chỉ TLS | Not Ready | TEST_REPORT; Docker E2E 28/11 |
| Android | Built (APK 0.2.0 trên máy Calvin; chưa ký phát hành; chưa có AAB) | Chưa cài trên thiết bị | Not Started | Not Started | Not Started | Chưa thử trên điện thoại; API phải truy cập được từ thiết bị | Keystore phát hành; máy chủ API truy cập được | Not Ready | Thread Build Windows 28/11 |
| iOS | Not Built | Not Started | Not Started | Not Started | Not Started | — | macOS/Xcode, Apple Developer Account | Not Ready | — |
| Backend/API + DB | Built (Docker image vbp360-api, PostgreSQL 16) | Docker E2E: nâng cấp migration 001→014 OK | BE 232/232 đạt trên main 836250d (chạy lại 28/11) | security.test đạt; npm audit prod 0 lỗ hổng; chưa pentest | Not Started | Rate limit/job trong bộ nhớ; chưa backup/restore; chưa TLS | Máy chủ thật | Not Ready | Rà soát 28/11; TEST_REPORT |

## Điều kiện còn thiếu

- Windows: chứng thư ký mã (BLK-002), cài thử bản build mới nhất, máy sạch, gỡ cài, auto-update.
- Android: keystore phát hành (BLK-003), thiết bị thật, API truy cập được từ điện thoại, AAB.
- iOS: macOS/Xcode + Apple Developer Account (BLK-004).
- Web: máy chủ, tên miền nội bộ, chứng chỉ TLS (BLK-001), thử Edge/Firefox/Safari.
