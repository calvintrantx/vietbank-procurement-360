# Sao lưu CSDL + kho tài liệu + .env vào backups\<thời điểm>\ (chạy khi hệ thống đang chạy).
#   powershell -ExecutionPolicy Bypass -File .\backup.ps1 [-Dest D:\SaoLuu]
param([string]$Dest = "backups")
$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot
$ts = Get-Date -Format "yyyyMMdd-HHmmss"
$dir = Join-Path $Dest $ts
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$envs = @{}; Get-Content .env | Where-Object { $_ -match "^[A-Z_]+=" } | ForEach-Object { $k, $v = $_ -split "=", 2; $envs[$k] = $v }
$user = if ($envs.POSTGRES_USER) { $envs.POSTGRES_USER } else { "vbp" }
$db = if ($envs.POSTGRES_DB) { $envs.POSTGRES_DB } else { "vbp360" }
$compose = @("compose", "-f", "docker-compose.yml", "--env-file", ".env")
# Ghi file nhị phân bên trong container rồi docker cp ra (PowerShell 5 làm hỏng dữ liệu nhị phân khi chuyển hướng >).
Write-Host "> CSDL"
docker @compose exec -T db sh -c "pg_dump -U $user -d $db -Fc -f /tmp/vbp360.dump"; if ($LASTEXITCODE -ne 0) { throw "pg_dump lỗi" }
$dbc = (docker @compose ps -q db).Trim(); docker cp "${dbc}:/tmp/vbp360.dump" (Join-Path $dir "db.dump"); docker exec $dbc rm -f /tmp/vbp360.dump
Write-Host "> Kho tài liệu"
docker @compose exec -T api sh -c "tar -C /data/documents -czf /tmp/documents.tar.gz ."; if ($LASTEXITCODE -ne 0) { throw "tar lỗi" }
$apic = (docker @compose ps -q api).Trim(); docker cp "${apic}:/tmp/documents.tar.gz" (Join-Path $dir "documents.tar.gz"); docker exec $apic rm -f /tmp/documents.tar.gz
Copy-Item .env (Join-Path $dir "env.backup")
Get-ChildItem $dir -File | Get-FileHash -Algorithm SHA256 | ForEach-Object { "$($_.Hash.ToLower())  $(Split-Path $_.Path -Leaf)" } | Set-Content (Join-Path $dir "SHA256SUMS")
Write-Host "Đã sao lưu: $dir. Chép thư mục này ra ổ khác / máy khác; env.backup chứa secret." -ForegroundColor Green
