# MASTER EXECUTION PLAN – VIETBANK PROCUREMENT 360

> Tệp sinh tự động bởi `pmo/generate.py` từ `pmo/data/*.csv` (v2.1, 28/11/2026). Không sửa tay: sửa CSV rồi chạy lại.

Designed by Calvin Tran.

## Tóm tắt

- Effort còn lại: **811–1674 ngày công** (243 task). Tuần tương đối tính với giả định 2 FTE/phase; không phải deadline.
- Critical Path: Register duyệt → DEF-001/002 + PR Closed → E2E luồng ghi → merge PR #1/#2 + hồi quy → backup/pentest/tải → máy chủ UAT HTTPS → bộ cài ký số → UAT → bàn giao.

## Phase

| Phase | Tên | Tasks | Effort (ngày công) | Phụ thuộc | Tuần min | Tuần max | Điều kiện ra |
|---|---|---|---|---|---|---|---|
| Phase 1 | Requirements Reconciliation & Architecture Review | 8 | 13–27 | — | 1–2 | 1–3 | Register được Calvin xác nhận; ADR modular monolith → microservices theo giai đoạn |
| Phase 2 | Core System Completion & Defect Remediation | 86 | 229–458 | — | 1–23 | 1–46 | Luồng PR → TTMS → HĐ → Nghiệm thu → Thanh toán → Closed chạy E2E trên trình duyệt |
| Phase 3 | Low-code/No-code & Configuration Platform | 27 | 173–324 | P1 | 3–20 | 4–36 | Cấu hình có Draft→Approve→Publish→Rollback; test đạt |
| Phase 4 | Automation, SLA, KPI & Reporting | 41 | 110–238 | P2 | 24–34 | 47–70 | Báo cáo đối chiếu số liệu; job có retry/idempotency |
| Phase 5 | Enterprise Architecture & Integration | 18 | 92–200 | P1 | 3–12 | 4–23 | SMTP/SSO hoạt động ở môi trường thử; 1 service tách thí điểm |
| Phase 6 | AI Copilot & Business-specific AI | 20 | 66–159 | P2 | 24–30 | 47–62 | LLM thật được duyệt; bộ câu hỏi đánh giá đạt ngưỡng |
| Phase 7 | Full System Integration | 8 | 18–37 | P3, P4, P5, P6 | 35–36 | 71–74 | Hồi quy toàn bộ đạt trên main |
| Phase 8 | Security, Performance & Quality Assurance | 13 | 35–76 | P7 | 37–40 | 75–82 | Không còn Critical/High; NFR đạt ngưỡng duyệt |
| Phase 9 | Cross-platform Build & Testing | 9 | 23–49 | P7 | 37–39 | 75–79 | 4 nền tảng cài & chạy luồng chính |
| Phase 10 | Installation, UAT & Final Delivery | 13 | 52–106 | P8, P9 | 41–46 | 83–93 | Biên bản UAT; Release checklist đạt; Production Ready |

## Critical Path

| Seq | Task | REQ | Mô tả | Trạng thái | Effort |
|---|---|---|---|---|---|
| 1 | T-MN-054 | REQ-MN-054 | Hoàn thiện: Implementation & QC: bảng Menu/Submenu/Module/Feature/Data Field/Current/Required Change/Dependency/Acceptan | In Progress | 2–3 |
| 2 | T-PM-002 | REQ-PM-002 | Kiểm thử & đóng: Master Requirements Register duy nhất, Requirement ID, truy vết, sinh báo cáo từ một nguồn — còn: Đồng  | Not Started | 1–3 |
| 3 | T-PMO-001 | REQ-PM-002 | Calvin xác nhận Master Requirements Register và các quyết định Q-01…Q-15 | In Progress | 1–2 |
| 4 | T-EA-015 | REQ-EA-015 | Phát triển: NFR có ngưỡng đo được: Availability, Response, Latency, Concurrent Users, Throughput, Data Volume, RPO/RTO — | Blocked | 5–10 |
| 9 | T-CP-022 | REQ-CP-022 | Kiểm thử & đóng: Approval Matrix mặc định 9 dải (biên bao gồm; DECISION_LOG D-14) cấu hình được (thêm cấp, ngưỡng tiền,  | Blocked | 3–5 |
| 10 | T-CP-032 | REQ-CP-032 | Phát triển: Chặn yêu cầu thanh toán khi mốc chưa nghiệm thu — còn: Quy tắc nghiệp vụ còn thiếu (DEF-001) | Not Started | 1–2 |
| 11 | T-INT-004 | REQ-MN-054 | Review và merge PR #5 (feature/menu-restructure, migration 050–069) khi đạt hồi quy và AT-MN | Not Started | 1–3 |
| 12 | T-MN-002 | REQ-MN-002 | Kiểm thử & đóng: Master Menu: 8 menu đầu đúng thứ tự (Tổng quan, Ngân sách/Kế hoạch, YCMS TTNS/PR, RFx, TTMS/PO, Gói mua | Not Started | 5–8 |
| 13 | T-MN-013 | REQ-MN-013 | Hoàn thiện: Parent/Child PR: chia theo 10 tiêu chí; PR con đủ ~30 trường; truy xuất hai chiều; tách dữ liệu kế thừa/phát | Not Started | 5–8 |
| 14 | T-MN-023 | REQ-MN-023 | Hoàn thiện: TTMS/PO Master: phân biệt TTMS (hồ sơ trình) và PO (đơn đặt hàng); không bắt buộc 1-1; Parent/Child PO — còn | Not Started | 3–6 |
| 15 | T-MN-024 | REQ-MN-024 | Hoàn thiện: PR Traceability: 1 PR›nhiều TTMS/PO, nhiều PR/PR con›1 TTMS, 1 TTMS nhiều Vendor, mua từng phần; PO line›PR  | Not Started | 5–10 |
| 16 | T-MN-029 | REQ-MN-029 | Phát triển: Gói mua sắm là đối tượng tổng hợp liên kết hồ sơ nguồn (không tạo lại dữ liệu); phân biệt gói kế hoạch và gó | Not Started | 3–5 |
| 17 | T-MN-050 | REQ-MN-050 | Hoàn thiện: End-to-end Data Integrity Budget›Plan›PR›Child PR›RFx›Quotation›Evaluation›Negotiation›TTMS›Approval›PO›Pack | Not Started | 5–10 |
| 18 | T-MN-051 | REQ-MN-051 | Hoàn thiện: Financial Calculation Dictionary: định nghĩa, công thức, đơn vị, nguồn cho mọi chỉ số; không cộng các giai đ | Not Started | 3–5 |
| 19 | T-QA-001 | REQ-PM-004 | Bộ E2E Playwright cho luồng ghi chính: Kế hoạch → PR → Tiếp nhận → RFQ → TTMS → duyệt 2 cấp → HĐ → Nghiệm thu → Thanh to | Not Started | 5–8 |
| 20 | T-CP-033 | REQ-CP-033 | Phát triển: Đóng PR (Closed) sau khi thanh toán xong; luồng xuyên suốt PR → Closed — còn: Toàn bộ | Not Started | 2–3 |
| 21 | T-INT-001 | REQ-XP-001 | Cài thử bộ cài Windows mới nhất, rồi merge PR #1 vào main | Not Started | 1–2 |
| 22 | T-SE-019 | REQ-SE-019 | Phát triển: Secure session/token trên thiết bị (HttpOnly cookie Web, Keychain/Keystore mobile) — còn: DEF-004 | Not Started | 3–5 |
| 95 | T-LC-018 | REQ-LC-018 | Kiểm thử & đóng: Configuration Governance: Draft, Preview, Validation, Test, Approval, Publish, Version, Rollback, Effec | Not Started | 10–15 |
| 201 | T-MN-055 | REQ-MN-055 | Phát triển: 35 acceptance test bắt buộc (AT-MN-01…35), chỉ xác nhận khi có kiểm thử thực tế và bằng chứng — còn: Toàn bộ | Not Started | 5–8 |
| 202 | T-QA-002 | REQ-PM-004 | Hồi quy toàn hệ thống sau khi merge PR #1, #2, Admin Studio | Not Started | 3–5 |
| 209 | T-SE-017 | REQ-SE-017 | Phát triển: Encryption in transit (TLS) — còn: Cấu hình TLS nginx | Blocked | 1–2 |
| 210 | T-SE-026 | REQ-SE-026 | Phát triển: Backup & Restore — còn: Script backup/restore + kiểm thử | Not Started | 3–5 |
| 211 | T-SE-029 | REQ-SE-029 | Hoàn thiện: Dependency audit, container scan, DAST/ZAP, pentest độc lập — còn: Pub/Flutter audit, quét container, ZAP, p | In Progress | 5–10 |
| 212 | T-EA-007 | REQ-EA-007 | Phát triển: Performance: thời gian phản hồi API/màn hình, dashboard — còn: Kịch bản tải + đo | Blocked | 5–8 |
| 222 | T-OPS-001 | REQ-EA-010 | Cấp máy chủ UAT on-prem (VM Linux), tên miền nội bộ, chứng chỉ TLS | Blocked | 2–5 |
| 223 | T-XP-001 | REQ-XP-001 | Kiểm thử & đóng: Windows: ERP_Procurement.exe, ERP_Procurement_Setup.exe, Desktop Shortcut, Start Menu, Uninstaller — cò | Blocked | 2–3 |
| 224 | T-XP-003 | REQ-XP-003 | Kiểm thử & đóng: Web: build, secure URL HTTPS, deployment — còn: HTTPS, tên miền nội bộ | Blocked | 2–3 |
| 225 | T-XP-005 | REQ-XP-005 | Kiểm thử & đóng: Android APK/AAB, ký, cài đặt, thử chức năng — còn: Thử trên thiết bị; AAB; ký | Blocked | 2–4 |
| 226 | T-XP-006 | REQ-XP-006 | Phát triển: iOS: signed build, TestFlight/App Store, thử chức năng — còn: Toàn bộ | Blocked | 3–5 |
| 231 | T-PM-005 | REQ-PM-005 | Phát triển: UAT với người dùng Phòng Mua sắm — còn: Toàn bộ | Blocked | 10–20 |
| 232 | T-XP-010 | REQ-XP-010 | Hoàn thiện: Nâng cấp không mất dữ liệu (migration checksum) và rollback — còn: Quy trình rollback + test | Not Started | 3–6 |
| 233 | T-XP-015 | REQ-XP-015 | Hoàn thiện: Final Handover: source, installer, deployment package, test reports, manuals — còn: Toàn bộ khi đạt Release  | In Progress | 3–5 |

## WBS đầy đủ

Xem `pmo/data/tasks.csv` hoặc `pmo/output/Vietbank_Procurement_360_Development_Roadmap.xlsx` (sheet WBS Tasks).
