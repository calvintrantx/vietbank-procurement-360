# 12. Architecture Gap Analysis & Lộ trình Microservices

Designed by Calvin Tran. 28/11/2026. Quyết định chính ghi tại `docs/adr/`.

## 1. Hiện trạng kiến trúc (đã kiểm chứng trong mã nguồn)

| Thành phần | Hiện trạng |
|---|---|
| Kiểu kiến trúc | **Modular Monolith**: 1 tiến trình API (Node 22, Fastify 5, TypeScript), 21 module trong `backend/src/modules/*`, dùng chung `core/` (RBAC, audit, lỗi, tiền tệ) |
| Dữ liệu | 1 PostgreSQL 16, migration có checksum, audit hash-chain chống sửa, tiền `numeric` |
| Tiến trình nền | Chạy trong cùng tiến trình API: hàng đợi email, quét nhắc việc, báo cáo hẹn giờ, hoàn nguyên bàn giao, (mới) Automation |
| Giao tiếp nội bộ | Gọi hàm trực tiếp giữa module; một số truy vấn JOIN chéo bảng của module khác (PR ↔ Task ↔ TTMS ↔ Hợp đồng ↔ Thanh toán) |
| Sự kiện | Notification Engine (`emit`) + outbox email; (mới) bảng `domain_events` làm Transactional Outbox |
| Client | Flutter (Web/Windows/Android/iOS), một codebase |
| Triển khai | Docker Compose: `db`, `api`, `web` (nginx) |
| Bảo mật | JWT + refresh xoay vòng, MFA TOTP, RBAC 4 tầng, SoD, 404 chống IDOR, rate limit trong bộ nhớ |

## 2. Đánh giá theo nguyên tắc ở mục 7

| Nguyên tắc | Hiện trạng | Đánh giá |
|---|---|---|
| API-first | REST `/api/v1`, OpenAPI tự sinh | Đạt cơ bản; chưa có hợp đồng API theo phiên bản cho bên ngoài |
| Domain-driven Design | Module theo nghiệp vụ, nhưng chia sẻ bảng | Một phần: cần "sở hữu dữ liệu" rõ trước khi tách |
| Loose Coupling / High Cohesion | Module gắn kết cao; ghép nối qua DB | Trung bình |
| Event-driven | Outbox email + domain events (mới) | Mới bắt đầu |
| Independent Deployment | Không (1 artifact) | Chưa |
| API Gateway | nginx reverse proxy | Chưa có gateway nghiệp vụ |
| Service Authentication | Không cần (1 tiến trình) | Chưa |
| Centralized Logging | Log JSON có request id | Một phần |
| Distributed Tracing | Không | Chưa |
| Health Monitoring | `/health` | Một phần |
| Fault Isolation | Tiến trình nền lỗi có thể ảnh hưởng API (chung tiến trình) | Rủi ro |
| Horizontal Scaling | Rate limit + job trong bộ nhớ, chưa an toàn khi nhiều instance (I-003) | Rủi ro |
| Service Versioning | `/api/v1` | Một phần |

## 3. Khuyến nghị trung thực

**Không tách Microservices hàng loạt ở giai đoạn này.** Lý do:

1. Quy mô dự kiến (khoảng 300 người dùng nội bộ, 60 đồng thời) nằm trong năng lực của 2 instance monolith sau load balancer. Microservices không giải quyết bài toán hiệu năng nào đang tồn tại.
2. Luồng nghiệp vụ lõi (PR › TTMS › Hợp đồng › Thanh toán) cần **giao dịch nhất quán mạnh** (ngân sách, cam kết, thanh toán ≤ giá trị hợp đồng). Tách sớm buộc dùng Saga và nhất quán cuối cùng cho dữ liệu tài chính, tăng rủi ro sai số và chi phí kiểm toán.
3. Nguồn lực vận hành của Vietbank cho 15–19 service (CI/CD riêng, giám sát, tracing, quản lý secret, vá lỗi) chưa được xác nhận.
4. Core đang trong giai đoạn giao hàng; viết lại sẽ làm chậm đường găng mà chưa chứng minh được lợi ích.

**Chiến lược chọn:** Modular Monolith có ranh giới cứng + Event-driven + **Strangler Fig** cho những phần có lý do tách rõ ràng. Mỗi lần tách phải thoả tiêu chí ở mục 5.

## 4. Business Domains và Service Boundaries mục tiêu

| Domain / Service mục tiêu | Module hiện tại | Dữ liệu sở hữu | Đề xuất | Giai đoạn |
|---|---|---|---|---|
| Identity & Access | auth, users (roles) | users, roles, sessions, MFA | Giữ trong lõi; tích hợp IdP (SSO) qua OIDC/SAML | Giữ |
| Organization & User | users, master (departments, teams) | departments, teams | Giữ; đồng bộ HRM qua Integration | Giữ |
| Master Data | master, catalogue, package types | danh mục | Giữ; Master Data Builder trên Configuration | Giữ |
| Budget & Planning | plans, finance | plans, plan lines | Giữ (nhất quán mạnh với PR/TTMS) | Giữ |
| Procurement | pr, rfq, ttms | PR, RFQ, TTMS | Giữ (lõi giao dịch) | Giữ |
| Workflow & Approval | pr/workflow, approval matrix, (mới) WORKFLOW config | definitions, instances | Module riêng trong monolith; engine thực thi Phase C | C (module) |
| Vendor | vendors | vendors, scorecard | Ứng viên tách muộn (ít giao dịch chéo) | D (tuỳ chọn) |
| Contract | contracts, deliveries | contracts, appendices, milestones | Giữ (gắn thanh toán) | Giữ |
| Document Management | documents | file, versions, share links | **Ứng viên tách sớm**: tải I/O lớn, quét mã độc, OCR, watermark, mở rộng lưu trữ độc lập | C |
| Payment | contracts (payment milestones) | milestones, payments | Giữ (nhất quán với hợp đồng / ngân sách) | Giữ |
| Task & Workload | tasks, assignments | tasks | Giữ | Giữ |
| KPI & SLA | kpi, sla | KPI, periods | Giữ; tính toán nặng có thể chạy ở worker | B (worker) |
| Reporting & Analytics | analytics, dashboard | dashboards, reports | Tách **read model** (replica / materialized view) trước, service sau | C |
| Notification | notifications | rules, templates, outbox | **Ứng viên tách sớm** (worker riêng): chỉ đọc sự kiện, gửi email/push, lỗi không ảnh hưởng API | B (worker) › C (service) |
| Automation | (mới) config/automation | domain_events, automation_runs | Worker riêng cùng mã nguồn, dùng `SKIP LOCKED` | B (worker) |
| AI Copilot | (nhánh AI) ai | KB, AI logs | **Ứng viên tách sớm**: phụ thuộc nhà cung cấp ngoài, có thể tắt, cần cô lập dữ liệu | C |
| Integration | (mới) Integration Hub | endpoints, mappings, logs | **Ứng viên tách**: cô lập lỗi hệ thống ngoài | C |
| Audit & Compliance | core/audit, audit routes | audit_logs (hash-chain) | Giữ ghi trong cùng transaction (bắt buộc); có thể sao chép sang SIEM | Giữ + đẩy SIEM |
| Configuration | (mới) config | config_items, config_versions | Giữ trong lõi (mọi module đọc cấu hình) | Giữ |

## 5. Tiêu chí tách một service (phải thoả ít nhất 2, và không vi phạm điều kiện chặn)

Lợi ích: (a) cần mở rộng tài nguyên độc lập (I/O, CPU, bộ nhớ khác biệt rõ), (b) cần cô lập lỗi / bảo mật (gọi hệ thống ngoài, nhà cung cấp AI), (c) chu kỳ phát hành khác hẳn lõi, (d) đội phát triển riêng.

Điều kiện chặn: cần giao dịch ACID với dữ liệu tài chính của module khác; chưa có tracing / giám sát / CI riêng; chưa có người vận hành.

## 6. Lộ trình theo giai đoạn

| Giai đoạn | Nội dung | Kết quả kiểm chứng |
|---|---|---|
| **A (đã làm)** | Transactional Outbox `domain_events`; Automation Engine dùng `SKIP LOCKED` (an toàn nhiều instance); nền cấu hình | Test outbox / idempotency / retry đạt |
| **B** | Ranh giới cứng trong monolith: lint cấm import chéo `modules/*/service` ngoài API công khai của module; tách **worker process** (cùng image, `ROLE=worker`) cho email, nhắc việc, báo cáo, automation; Redis cho rate limit; OpenTelemetry tracing + metrics Prometheus; Helm chart | 2 instance API + 1 worker chạy không trùng job; trace xuyên suốt |
| **C** | Strangler: tách **Document Service**, **Notification Service**, **AI Gateway**, **Integration Hub** thành service riêng, giao tiếp qua REST nội bộ có xác thực service (JWT ký nội bộ / mTLS) + sự kiện từ outbox; API Gateway (Kong / nginx + auth) ở biên; read model cho Reporting | Tắt 1 service không làm dừng luồng PR; hợp đồng API có phiên bản |
| **D (tuỳ nhu cầu đo được)** | Xem xét tách Vendor, Reporting; message broker (RabbitMQ / Kafka on-prem) nếu lưu lượng sự kiện vượt khả năng outbox bảng | Có số đo chứng minh nhu cầu |

Nhất quán dữ liệu khi đã tách: outbox + consumer idempotent (đã có mẫu ở Automation); Saga dạng **orchestration** chỉ cho luồng chéo service không phải tài chính (ví dụ: tạo hợp đồng › xin cấp tài liệu › gửi thông báo). Dữ liệu tài chính lõi không tách khỏi một database trong lộ trình này.

## 7. Sơ đồ

### 7.1 Enterprise Architecture (mục tiêu)

```mermaid
flowchart LR
  subgraph Clients
    W[Web Flutter] --- WIN[Windows] --- AND[Android] --- IOS[iOS]
  end
  subgraph Edge[Biên - DMZ nội bộ]
    GW[API Gateway / nginx TLS]
  end
  subgraph Core[VIETBANK PROCUREMENT 360 - Core]
    API[Modular Monolith API<br/>Procurement, Budget, Contract, Payment, Task, KPI/SLA, Vendor, Config]
    WK[Worker<br/>Email, Reminder, Report, Automation]
  end
  subgraph Platform[Dịch vụ nền tảng]
    DOC[Document Service]
    NOTI[Notification Service]
    AIG[AI Gateway]
    INT[Integration Hub]
  end
  DB[(PostgreSQL primary/standby)]
  FS[(Kho tài liệu mã hoá)]
  Clients --> GW --> API
  API --> DB
  WK --> DB
  API -. domain_events .-> WK
  API --> DOC --> FS
  WK --> NOTI
  API --> AIG
  INT <--> EXT[ERP / HRM / CRM / M365 / Power BI]
  WK --> INT
```

### 7.2 Microservices Architecture (giai đoạn C)

```mermaid
flowchart TB
  GW[API Gateway: xác thực JWT, rate limit, định tuyến /api/v1]
  GW --> CORE[Core Procurement Monolith]
  GW --> DOCS[Document Service]
  GW --> AIS[AI Gateway]
  CORE -- outbox events --> BUS{{Event relay<br/>outbox poller / broker}}
  BUS --> NOTIS[Notification Service]
  BUS --> INTS[Integration Hub]
  BUS --> AUTO[Automation Worker]
  CORE -- REST nội bộ, JWT service --> DOCS
  AIS -- chỉ đọc qua API có phân quyền --> CORE
  subgraph Obs[Quan sát]
    OTEL[OpenTelemetry Collector] --> TR[Tracing] & MET[Metrics] & LOG[Log tập trung]
  end
  CORE & DOCS & AIS & NOTIS & INTS -.-> OTEL
```

### 7.3 Low-code / No-code Platform

```mermaid
flowchart LR
  subgraph Studio[Administration Studio]
    FB[Form & Dynamic Field] --- WB[Workflow Builder] --- AB[Automation Builder] --- RB[Role & Permission] --- AM[Approval Matrix] --- NB[Notification/Email] --- DB2[Dashboard/Report]
  end
  Studio -->|Draft| GOV[Configuration Governance<br/>Validate › Test › Submit › Review › Approve › Publish<br/>Version, Effective Date, Rollback, Export/Import]
  GOV --> EXP[Safe Expression Engine<br/>không eval, hàm danh sách trắng]
  GOV --> STORE[(config_items / config_versions<br/>bất biến sau publish)]
  STORE --> RT[Runtime đọc phiên bản hiệu lực]
  RT --> M1[Custom Field API] & M2[Workflow Engine] & M3[Automation Engine] & M4[Reporting]
  GOV --> AUD[(audit_logs hash-chain)]
```

### 7.4 Visual Workflow Builder

```mermaid
flowchart LR
  S((START)) --> T1[TASK Tiếp nhận<br/>SLA 2 ngày] --> C{CONDITION<br/>pr.budget_amount_vnd >= 5 tỷ}
  C -- có --> P[[PARALLEL_SPLIT]] --> A1[CNTT thẩm định] & A2[Tài chính thẩm định] --> J[[PARALLEL_JOIN]] --> AP1[APPROVAL HĐQLMS<br/>SEQUENTIAL, Maker-Checker]
  C -- mặc định --> AP2[APPROVAL Trưởng phòng<br/>ANY]
  AP1 --> E((END))
  AP2 --> E
  AP1 -. RETURN .-> T1
  AP2 -. REJECT .-> T1
```

Kiểm tra trước khi publish: đúng 1 START, có END, mọi bước tới được từ START, mọi bước kết thúc được (không deadlock), CONDITION có nhánh mặc định, không vòng lặp trên luồng chính (trả lại dùng RETURN), điều kiện chỉ dùng trường hợp lệ. Mô phỏng trả đường đi và tổng SLA.

### 7.5 Dynamic Data Model

```mermaid
erDiagram
  config_items ||--o{ config_versions : "phiên bản"
  config_versions ||--o{ entity_custom_data : "kiểm tra theo"
  config_items ||--o{ automation_runs : "quy tắc"
  config_versions ||--o{ automation_runs : "phiên bản quy tắc"
  domain_events ||--o{ automation_runs : "sự kiện"
  config_items { uuid id varchar kind varchar code varchar entity bool is_active }
  config_versions { uuid id int version_no varchar status jsonb payload char payload_hash timestamptz effective_from uuid submitted_by uuid reviewed_by uuid approved_by }
  entity_custom_data { varchar entity uuid entity_id jsonb data int version }
  domain_events { bigint id varchar event varchar entity uuid entity_id jsonb payload varchar dedupe_key varchar status }
  automation_runs { uuid id varchar status int attempts jsonb results text last_error }
```

Lý do chọn jsonb thay vì EAV nhiều dòng: một dòng / bản ghi, kiểm tra kiểu ở tầng ứng dụng theo phiên bản cấu hình, index GIN cho lọc, không cần JOIN theo từng trường; dữ liệu lịch sử của trường ngừng sử dụng vẫn giữ.

### 7.6 Real-time Automation Architecture

```mermaid
sequenceDiagram
  participant U as Người dùng
  participant API as API (transaction)
  participant OB as domain_events (outbox)
  participant W as Automation Worker
  participant R as automation_runs
  U->>API: Giao task / chuyển bước PR
  API->>API: Ghi nghiệp vụ + audit
  API->>OB: INSERT sự kiện (dedupe_key UNIQUE)
  API-->>U: 200 OK (commit 1 lần)
  loop mỗi 30 giây (SKIP LOCKED)
    W->>OB: Lấy sự kiện PENDING
    W->>R: Lập run cho quy tắc hiệu lực (UNIQUE phiên bản + sự kiện)
    W->>W: IF điều kiện (Safe Expression)
    W->>W: THEN hành động (NOTIFY / CREATE_TASK / LOG), lưu kết quả từng hành động
    alt lỗi
      W->>R: RETRY sau 1, 2, 4... phút, quá hạn mức -> FAILED + audit
    end
  end
```

### 7.7 AI Platform Architecture (phối hợp thread AI Copilot)

```mermaid
flowchart LR
  UI[Copilot trong ứng dụng] --> AIS[AI Service]
  AIS --> POL[Policy: RBAC, phân loại dữ liệu, giới hạn chi phí]
  POL --> RAG[Knowledge Base + RAG có phiên bản]
  POL --> TOOLS[Controlled Tools: chỉ đọc qua API có phân quyền]
  POL --> GWY[AI Provider Gateway]
  GWY --> ONP[LLM on-premise] & PRV[Private Cloud AI] & APR[Nhà cung cấp được Vietbank phê duyệt]
  AIS --> HITL[Human-in-the-loop: AI không phê duyệt, không thanh toán]
  STUDIO[AI Studio - cấu hình Use Case qua Configuration Governance] --> AIS
```

### 7.8 Open Ecosystem & CRM Integration

```mermaid
flowchart LR
  CORE[Core Procurement] -- domain_events --> HUB[Integration Hub]
  HUB -- Webhook ký HMAC / REST --> CRM[CRM bất kỳ]
  HUB -- REST / file --> ERP[ERP / Kế toán]
  HUB -- đồng bộ định kỳ --> HRM[HRM]
  HUB -- Graph API --> M365[Exchange / Teams / SharePoint]
  HUB -- dataset chỉ đọc --> BI[Power BI / Data Warehouse]
  HUB --> MON[Giám sát tích hợp, retry, nhật ký]
  CFG[Integration Studio: endpoint, mapping, tần suất, bật/tắt] --> HUB
```

System of Record đề xuất: Nhân sự = HRM; Nhà cung cấp = Procurement 360 (trừ khi ERP đã là nguồn); PO / thanh toán kế toán = ERP; Khách hàng ngân hàng = CRM (**Procurement 360 không lưu**). Cần Vietbank xác nhận.

### 7.9 On-premise / Private Cloud Deployment

```mermaid
flowchart TB
  subgraph DMZ
    LB[Load Balancer / WAF, TLS]
  end
  subgraph AppZone[Vùng ứng dụng]
    A1[API node 1] & A2[API node 2]
    WK1[Worker]
    WEB[Web static nginx]
  end
  subgraph DataZone[Vùng dữ liệu]
    PG1[(PostgreSQL primary)] --> PG2[(Standby, streaming replication)]
    FS[(Kho tài liệu mã hoá / NAS)]
    BK[(Backup WAL + snapshot, offsite)]
  end
  subgraph DR[Site DR]
    PGDR[(PostgreSQL DR)]
  end
  LB --> WEB & A1 & A2
  A1 & A2 & WK1 --> PG1
  A1 & A2 --> FS
  PG1 --> BK
  PG2 -.-> PGDR
```

Mô hình triển khai: Docker Compose (thử nghiệm / chi nhánh nhỏ), VM (systemd + Node), Kubernetes / OpenShift (Helm chart, Phase B). Cấu hình ứng dụng 100% qua biến môi trường, không phụ thuộc môi trường. Không bắt buộc Public Cloud hay AI bên ngoài để chạy Core.
