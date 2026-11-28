# Build ban Windows + bo cai. CHUA CHAY THU (can Windows 10/11, Visual Studio 2022 Desktop C++, Flutter, Inno Setup 6).
param(
  [Parameter(Mandatory=$true)][string]$ApiBaseUrl,   # vd. https://procurement.vietbank.local/api/v1
  [string]$Version = "0.2.0"
)
$ErrorActionPreference = "Stop"
Push-Location "$PSScriptRoot\..\frontend"
flutter pub get
flutter test
flutter build windows --release --dart-define=API_BASE_URL=$ApiBaseUrl
Pop-Location
Push-Location "$PSScriptRoot\..\installer\windows"
iscc /DAppVersion=$Version ERP_Procurement.iss
Pop-Location
Write-Host "Xong: installer\windows\output\ERP_Procurement_Setup.exe (chua duoc thu tren may Windows sach cho den khi ban kiem thu)"
