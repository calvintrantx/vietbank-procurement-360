# VIETBANK PROCUREMENT 360 - cài đặt / cập nhật trên máy văn phòng Windows (Docker Desktop), truy cập qua LAN.
# Mở PowerShell trong thư mục bộ cài rồi chạy:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -SeedAdmin          # tạo admin ban đầu
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -LanIp 10.1.2.3     # chỉ định IP LAN
#   (chạy PowerShell "Run as administrator" và thêm -OpenFirewall để mở cổng web trong tường lửa, chỉ mạng Domain / Private)
param([switch]$SeedAdmin, [string]$LanIp = "", [switch]$OpenFirewall)
$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot

function Fail($msg) { Write-Host $msg -ForegroundColor Red; exit 1 }
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Fail "Chưa cài Docker Desktop." }
docker compose version *> $null; if ($LASTEXITCODE -ne 0) { Fail "Thiếu Docker Compose v2." }
docker info *> $null; if ($LASTEXITCODE -ne 0) { Fail "Docker Desktop chưa chạy. Mở Docker Desktop rồi chạy lại." }
$compose = @("compose", "-f", "docker-compose.yml", "--env-file", ".env")

# 1) Nạp ảnh Docker từ bộ cài (docker load đọc trực tiếp file .tar.gz).
Get-ChildItem -Filter "vbp360-images-*.tar.gz" | ForEach-Object {
  Write-Host "> Nạp ảnh Docker từ $($_.Name)"
  docker load -i $_.FullName; if ($LASTEXITCODE -ne 0) { Fail "Không nạp được $($_.Name)" }
}

# 2) Địa chỉ LAN.
if (-not $LanIp) {
  $LanIp = (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq "Up" } |
    Select-Object -First 1).IPv4Address.IPAddress
  if (-not $LanIp) { $LanIp = "localhost" }
}

function RandHex([int]$n) { $b = New-Object byte[] $n; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString("x2") }) -join "" }
function RandB64() { $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) }
function SetEnv([string]$key, [string]$value) {
  $lines = Get-Content .env
  if ($lines -match "^$key=") { $lines = $lines -replace "^$key=.*", "$key=$value" } else { $lines += "$key=$value" }
  [IO.File]::WriteAllLines((Join-Path $PSScriptRoot ".env"), $lines)   # UTF-8 không BOM để Docker đọc đúng
}

# 3) .env lần đầu với secret ngẫu nhiên (không ghi đè file đã có).
if (-not (Test-Path .env)) {
  Write-Host "> Tạo .env với secret ngẫu nhiên"
  [IO.File]::WriteAllLines((Join-Path $PSScriptRoot ".env"), (Get-Content .env.example))
  SetEnv "POSTGRES_PASSWORD" (RandHex 24)
  SetEnv "JWT_SECRET" (RandHex 32)
  SetEnv "DATA_ENCRYPTION_KEY" (RandB64)
  $p = ((Get-Content .env) -match "^WEB_PORT=") -replace "WEB_PORT=", ""; if (-not $p) { $p = "8088" }
  SetEnv "APP_BASE_URL" "http://${LanIp}:$p"
  Write-Host "  Đã tạo .env. SAO LƯU file này cùng dữ liệu (chứa secret)."
} else { Write-Host "> Giữ nguyên .env đã có" }
$port = ((Get-Content .env) -match "^WEB_PORT=") -replace "WEB_PORT=", ""; if (-not $port) { $port = "8088" }
if (Test-Path VERSION) { $v = (Get-Content VERSION -Raw).Trim(); SetEnv "APP_VERSION" $v; Write-Host "> Phiên bản: $v" }

# 4) Khởi động.
Write-Host "> Khởi động dịch vụ"
docker @compose up -d --no-build; if ($LASTEXITCODE -ne 0) { Fail "docker compose up lỗi." }
Write-Host -NoNewline "> Chờ hệ thống sẵn sàng"
$ok = $false
for ($i = 0; $i -lt 90; $i++) {
  try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 "http://127.0.0.1:$port/health" | Out-Null; $ok = $true; break } catch { Write-Host -NoNewline "."; Start-Sleep 2 }
}
Write-Host ""
if (-not $ok) { Fail "Hệ thống chưa phản hồi sau 3 phút. Xem log: docker compose -f docker-compose.yml --env-file .env logs api" }

# 5) Tuỳ chọn: admin ban đầu.
if ($SeedAdmin) {
  $sec = Read-Host "Mật khẩu admin ban đầu (>= 12 ký tự, bắt buộc đổi ở lần đăng nhập đầu)" -AsSecureString
  $pw = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
  if ($pw.Length -lt 12) { Fail "Mật khẩu quá ngắn." }
  docker @compose run --rm -e "SEED_ADMIN_PASSWORD=$pw" api node dist/db/seed-cli.js
}

# 6) Tuỳ chọn: tường lửa (chỉ mạng Domain / Private, không mở cho Public).
if ($OpenFirewall) {
  if (-not (Get-NetFirewallRule -DisplayName "VBP360 Web $port" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName "VBP360 Web $port" -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow -Profile Domain,Private | Out-Null
  }
  Write-Host "> Đã cho phép cổng TCP $port (Domain / Private)"
}

docker @compose ps
Write-Host ""
Write-Host "Đã chạy. Người dùng trong mạng LAN mở:  http://${LanIp}:$port" -ForegroundColor Green
Write-Host "Trên chính máy này:                     http://localhost:$port"
Write-Host "Máy khác không mở được: chạy lại với -OpenFirewall (quyền admin) hoặc nhờ IT mở cổng TCP $port trong mạng nội bộ."
Write-Host "Sao lưu hằng ngày: powershell -ExecutionPolicy Bypass -File .\backup.ps1"
