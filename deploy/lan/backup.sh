#!/usr/bin/env bash
# Sao lưu CSDL + kho tài liệu + .env vào thư mục backups/<thời điểm>/ (chạy khi hệ thống đang chạy).
#   ./backup.sh            ./backup.sh /đường/dẫn/ổ-sao-lưu
# Khôi phục: xem README-LAN.md mục "Khôi phục".
set -euo pipefail
umask 077   # bản sao lưu chứa dữ liệu nghiệp vụ và secret: chỉ chủ sở hữu đọc được
cd "$(dirname "$0")"
DEST_ROOT=${1:-backups}
TS=$(date +%Y%m%d-%H%M%S)
DEST="$DEST_ROOT/$TS"
mkdir -p "$DEST"
COMPOSE=(docker compose -f docker-compose.yml --env-file .env)
set -a; . ./.env; set +a
echo "› CSDL"
"${COMPOSE[@]}" exec -T db pg_dump -U "${POSTGRES_USER:-vbp}" -d "${POSTGRES_DB:-vbp360}" -Fc > "$DEST/db.dump"
echo "› Kho tài liệu"
"${COMPOSE[@]}" exec -T api tar -C /data/documents -czf - . > "$DEST/documents.tar.gz"
cp .env "$DEST/env.backup"; chmod 600 "$DEST/env.backup"
( cd "$DEST" && sha256sum db.dump documents.tar.gz env.backup > SHA256SUMS 2>/dev/null || shasum -a 256 db.dump documents.tar.gz env.backup > SHA256SUMS )
echo "Đã sao lưu: $DEST ($(du -sh "$DEST" | cut -f1)). Chép thư mục này ra ổ khác / máy khác; file env.backup chứa secret."
