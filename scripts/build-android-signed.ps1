# Build APK ky bang keystore phat hanh cua Vietbank. NGUOI GIU KHOA tu chay script nay va tu go mat khau;
# mat khau khong duoc luu vao file, khong gui qua chat.
# Lan dau: tao keystore (hoi mat khau 2 lan). Cac lan sau: dung lai keystore cu.
# Vi du: .\scripts\build-android-signed.ps1 -ApiBaseUrl https://procurement.vietbank.local/api/v1
param(
  [Parameter(Mandatory=$true)][string]$ApiBaseUrl,
  [string]$Version = "0.2.0",
  [string]$Keystore = "$env:USERPROFILE\vietbank-keystore\vietbank-procurement.jks",
  [string]$Alias = "vietbank-procurement"
)
$ErrorActionPreference = "Continue"

if (-not $env:JAVA_HOME) {
  $jdk = Get-ChildItem "$env:USERPROFILE\vb360" -Directory -Filter "jdk-17*" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($jdk) { $env:JAVA_HOME = $jdk.FullName }
}
if (-not $env:JAVA_HOME) { throw "Chua co JDK 17 (JAVA_HOME)." }
$keytool = Join-Path $env:JAVA_HOME "bin\keytool.exe"
$flutter = (Get-Command flutter -ErrorAction SilentlyContinue).Source
if (-not $flutter) { $flutter = "$env:USERPROFILE\flutter\bin\flutter.bat" }

if (-not (Test-Path $Keystore)) {
  New-Item -ItemType Directory -Force (Split-Path $Keystore) | Out-Null
  Write-Host "Tao keystore moi: $Keystore" -ForegroundColor Cyan
  Write-Host "Ban se duoc hoi dat mat khau (it nhat 6 ky tu) va nhap lai. GHI NHO mat khau nay." -ForegroundColor Yellow
  & $keytool -genkeypair -v -keystore $Keystore -storetype PKCS12 -alias $Alias -keyalg RSA -keysize 4096 -validity 10000 `
    -dname "CN=Vietbank Procurement 360, OU=Procurement, O=Vietbank, L=Ho Chi Minh, C=VN"
  if ($LASTEXITCODE -or -not (Test-Path $Keystore)) { throw "Tao keystore that bai." }
  Write-Host "Da tao keystore. Hay sao luu file nay va mat khau o 2 noi an toan khac nhau." -ForegroundColor Green
}

$sec = Read-Host "Nhap mat khau keystore de ky APK" -AsSecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
$env:VBP_KEYSTORE_FILE = $Keystore
$env:VBP_KEYSTORE_PASSWORD = $plain
$env:VBP_KEY_ALIAS = $Alias
try {
  Push-Location "$PSScriptRoot\..\frontend"
  & $flutter build apk --release --build-name=$Version "--dart-define=API_BASE_URL=$ApiBaseUrl"
  $code = $LASTEXITCODE
} finally {
  Pop-Location
  Remove-Item Env:VBP_KEYSTORE_PASSWORD -ErrorAction SilentlyContinue
  $plain = $null
}
if ($code) { throw "Build APK that bai." }
$apk = Resolve-Path "$PSScriptRoot\..\frontend\build\app\outputs\flutter-apk\app-release.apk"
Write-Host "Xong: $apk" -ForegroundColor Green
