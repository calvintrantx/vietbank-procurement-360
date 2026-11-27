-- Gói mua sắm (Hàng hoá, Thiết bị hạ tầng, Tư vấn, Dịch vụ, Dự án, Sự kiện...): cách xác định giá trị của PR / TTMS.
--   ITEMIZED = hàng hoá có đơn giá từng hạng mục / thiết bị (PC, nội thất, quà tặng, lịch...)
--   MIXED    = gói dự án: vừa có hạng mục có đơn giá, vừa có phần trọn gói (không áp ràng buộc nào thêm)
--   LUMP_SUM = gói trọn gói, không có đơn giá từng hạng mục (hạ tầng, tư vấn, dự án): lấy theo tổng ngân sách PR / PR con
-- Danh mục do Admin tuỳ chỉnh (quyền master.manage); mã đã dùng không xoá, chỉ ngừng sử dụng.
CREATE TABLE package_types (
  code          varchar(30) PRIMARY KEY CHECK (code ~ '^[A-Z0-9_]{2,30}$'),
  name_vi       varchar(200) NOT NULL,
  name_en       varchar(200) NOT NULL,
  pricing_mode  varchar(10) NOT NULL CHECK (pricing_mode IN ('ITEMIZED', 'LUMP_SUM', 'MIXED')),
  description   text,
  sort_order    int NOT NULL DEFAULT 0,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE purchase_requests ADD COLUMN package_type varchar(30) REFERENCES package_types(code);
CREATE INDEX purchase_requests_package_type_idx ON purchase_requests (package_type) WHERE package_type IS NOT NULL;
