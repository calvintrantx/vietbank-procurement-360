-- Bảo mật kho tài liệu: kết quả quét mã độc và link chia sẻ có thời hạn.
ALTER TABLE documents
  ADD COLUMN scan_status varchar(20) NOT NULL DEFAULT 'NOT_SCANNED' CHECK (scan_status IN ('NOT_SCANNED','CLEAN')),
  ADD COLUMN scan_engine varchar(30),
  ADD COLUMN scanned_at  timestamptz;

CREATE TABLE document_share_links (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id    uuid NOT NULL REFERENCES documents(id),
  token_hash     char(64) NOT NULL UNIQUE,
  expires_at     timestamptz NOT NULL,
  max_downloads  int NOT NULL CHECK (max_downloads BETWEEN 1 AND 50),
  download_count int NOT NULL DEFAULT 0,
  note           varchar(200),
  created_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  revoked_by     uuid REFERENCES users(id)
);
CREATE INDEX document_share_links_doc_idx ON document_share_links (document_id);
