#!/usr/bin/env bash
# VIETBANK PROCUREMENT 360 - cài đặt / cập nhật trên MỘT máy văn phòng, người dùng truy cập qua mạng LAN.
# Chạy trong thư mục bộ cài (có docker-compose.yml, .env.example, có thể có vbp360-images-*.tar.gz).
#   ./install.sh                 # cài mới hoặc cập nhật (giữ nguyên dữ liệu và .env đã có)
#   ./install.sh --seed-admin    # thêm: tạo dữ liệu tham chiếu + tài khoản admin ban đầu (hỏi mật khẩu)
#   LAN_IP=10.1.2.3 ./install.sh # chỉ định địa chỉ LAN nếu máy có nhiều card mạng
# Không cần Internet nếu bộ cài có file ảnh Docker (.tar.gz). Không cần Flutter / Node trên máy văn phòng.
set -euo pipefail
cd "$(dirname "$0")"

SEED_ADMIN=false
for a in "$@"; do case "$a" in --seed-admin) SEED_ADMIN=true ;; *) echo "Tham số không hợp lệ: $a" >&2; exit 2 ;; esac; done

command -v docker >/dev/null || { echo "Chưa cài Docker (Docker Desktop hoặc Docker Engine)." >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Thiếu Docker Compose v2 (lệnh 'docker compose')." >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker chưa chạy. Mở Docker Desktop / khởi động dịch vụ docker rồi chạy lại." >&2; exit 1; }

COMPOSE=(docker compose -f docker-compose.yml --env-file .env)

# 1) Nạp ảnh Docker từ bộ cài (chế độ không Internet).
shopt -s nullglob
for f in vbp360-images-*.tar.gz; do echo "› Nạp ảnh Docker từ $f"; gunzip -c "$f" | docker load; done
shopt -u nullglob

# 2) Địa chỉ LAN của máy này.
detect_ip() {
  if [ -n "${LAN_IP:-}" ]; then echo "$LAN_IP"; return; fi
  local ip=""
  if command -v ip >/dev/null; then ip=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}'); fi
  if [ -z "$ip" ] && command -v ipconfig >/dev/null; then ip=$(ipconfig getifaddr en0 2>/dev/null || true); fi
  if [ -z "$ip" ] && command -v hostname >/dev/null; then ip=$(hostname -I 2>/dev/null | awk '{print $1}' || true); fi
  echo "${ip:-localhost}"
}
IP=$(detect_ip)

# 3) Tạo .env lần đầu với secret ngẫu nhiên (không ghi đè file đã có).
rand_hex() { openssl rand -hex "$1" 2>/dev/null || head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }
rand_b64() { openssl rand -base64 32 2>/dev/null || head -c 32 /dev/urandom | base64; }
if [ ! -f .env ]; then
  echo "› Tạo .env với secret ngẫu nhiên"
  umask 077
  sed -e "s#^POSTGRES_PASSWORD=.*#POSTGRES_PASSWORD=$(rand_hex 24)#" \
      -e "s#^JWT_SECRET=.*#JWT_SECRET=$(rand_hex 32)#" \
      -e "s#^DATA_ENCRYPTION_KEY=.*#DATA_ENCRYPTION_KEY=$(rand_b64)#" \
      .env.example > .env
  PORT=$(grep -E '^WEB_PORT=' .env | cut -d= -f2); PORT=${PORT:-8088}
  sed -i.bak "s#^APP_BASE_URL=.*#APP_BASE_URL=http://$IP:$PORT#" .env && rm -f .env.bak
  echo "  Đã tạo .env. SAO LƯU file này cùng dữ liệu: mất JWT_SECRET / DATA_ENCRYPTION_KEY thì phải đăng nhập lại và cài lại MFA."
else
  echo "› Giữ nguyên .env đã có"
fi
PORT=$(grep -E '^WEB_PORT=' .env | cut -d= -f2); PORT=${PORT:-8088}

# Phiên bản ảnh theo bộ cài (file VERSION): khi cập nhật, .env cũ được trỏ sang phiên bản mới.
if [ -f VERSION ]; then
  V=$(tr -d ' \r\n' < VERSION)
  if grep -qE '^APP_VERSION=' .env; then sed -i.bak "s#^APP_VERSION=.*#APP_VERSION=$V#" .env && rm -f .env.bak; else echo "APP_VERSION=$V" >> .env; fi
  echo "› Phiên bản: $V"
fi

# 4) Khởi động (API tự chạy migration khi khởi động).
echo "› Khởi động dịch vụ"
"${COMPOSE[@]}" up -d --no-build

echo -n "› Chờ hệ thống sẵn sàng"
ok=false
for _ in $(seq 1 90); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then ok=true; break; fi
  echo -n "."; sleep 2
done
echo
$ok || { echo "Hệ thống chưa phản hồi sau 3 phút. Xem log: docker compose -f docker-compose.yml --env-file .env logs api" >&2; exit 1; }

# 5) Tuỳ chọn: dữ liệu tham chiếu + admin ban đầu.
if $SEED_ADMIN; then
  read -r -s -p "Mật khẩu admin ban đầu (≥ 12 ký tự, sẽ bắt buộc đổi ở lần đăng nhập đầu): " PW; echo
  [ ${#PW} -ge 12 ] || { echo "Mật khẩu quá ngắn." >&2; exit 1; }
  "${COMPOSE[@]}" run --rm -e SEED_ADMIN_PASSWORD="$PW" api node dist/db/seed-cli.js
fi

"${COMPOSE[@]}" ps
cat <<MSG

Đã chạy. Người dùng trong mạng LAN mở:  http://$IP:$PORT
Trên chính máy này:                     http://localhost:$PORT
Nếu máy khác không mở được: cho phép cổng TCP $PORT vào máy này trong tường lửa (chỉ trong mạng nội bộ).
Sao lưu hằng ngày: ./backup.sh
MSG
