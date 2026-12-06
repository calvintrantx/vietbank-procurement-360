#!/usr/bin/env bash
# Máy BUILD (có Flutter + Docker + mạng): tạo bộ cài chạy offline cho máy văn phòng.
#   deploy/lan/build-bundle.sh                 # ra dist/vbp360-lan-<phiên bản>/ và .tar.gz cùng tên
#   DEMO_MODE=true deploy/lan/build-bundle.sh  # bản demo (nút chọn nhanh tài khoản ở màn hình đăng nhập)
# Sau proxy doanh nghiệp: đặt HTTPS_PROXY và CORP_CA=/đường/dẫn/ca.crt trước khi chạy.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"
V=$(node -p "require('./backend/package.json').version" 2>/dev/null || sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' backend/package.json | head -1)
OUT="dist/vbp360-lan-$V"
FLUTTER=${FLUTTER:-flutter}

echo "› Build bản Web $V (cùng origin, gọi /api/v1 qua nginx)"
( cd frontend && "$FLUTTER" build web --release --no-web-resources-cdn --dart-define=DEMO_MODE="${DEMO_MODE:-false}" )

echo "› Build ảnh Docker"
API_ARGS=(--network host)
[ -n "${HTTPS_PROXY:-}" ] && API_ARGS+=(--build-arg HTTPS_PROXY="$HTTPS_PROXY")
[ -n "${CORP_CA:-}" ] && API_ARGS+=(--secret id=corp_ca,src="$CORP_CA")
DOCKER_BUILDKIT=1 docker build "${API_ARGS[@]}" -t "vbp360-api:$V" backend
docker build -f deploy/web.Dockerfile -t "vbp360-web:$V" .
docker pull postgres:16-alpine >/dev/null

echo "› Đóng gói vào $OUT"
rm -rf "$OUT"; mkdir -p "$OUT"
docker save "vbp360-api:$V" "vbp360-web:$V" postgres:16-alpine | gzip > "$OUT/vbp360-images-$V.tar.gz"
cp deploy/docker-compose.yml "$OUT/docker-compose.yml"
cp deploy/.env.example "$OUT/.env.example"
echo "APP_VERSION=$V" >> "$OUT/.env.example"
echo "$V" > "$OUT/VERSION"
cp deploy/lan/install.sh deploy/lan/backup.sh deploy/lan/install.ps1 deploy/lan/backup.ps1 deploy/lan/README-LAN.md "$OUT/"
( cd "$OUT" && sha256sum * > SHA256SUMS )
tar -C dist -czf "$OUT.tar.gz" "vbp360-lan-$V"
echo "Xong: $OUT.tar.gz ($(du -h "$OUT.tar.gz" | cut -f1)). Chép sang máy văn phòng, giải nén, chạy install.sh (Linux / macOS) hoặc install.ps1 (Windows)."
