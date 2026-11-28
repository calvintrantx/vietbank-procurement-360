# Build ban Windows + bo cai ERP_Procurement_Setup.exe.
# Can: Windows 10/11, Visual Studio Build Tools (Desktop development with C++), Flutter (stable), Inno Setup 6.
# Vi du: .\scripts\build-windows.ps1 -ApiBaseUrl https://procurement.vietbank.local/api/v1 -Version 0.2.0
param(
  [Parameter(Mandatory=$true)][string]$ApiBaseUrl,
  [string]$Version = "0.2.0",
  [switch]$SkipTests
)
# PowerShell 5.1 bien stderr cua lenh ngoai (flutter, iscc) thanh loi; kiem tra bang $LASTEXITCODE thay vi "Stop".
$ErrorActionPreference = "Continue"

function Find-Tool([string]$name, [string[]]$candidates) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($c in $candidates) { if (Test-Path $c) { return $c } }
  throw "Khong tim thay $name. Hay cai dat truoc (xem INSTALLATION_GUIDE.md)."
}

$flutter = Find-Tool "flutter" @("$env:USERPROFILE\flutter\bin\flutter.bat", "C:\src\flutter\bin\flutter.bat")
$iscc = Find-Tool "iscc" @(
  "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
  "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
  "$env:ProgramFiles\Inno Setup 6\ISCC.exe")

Push-Location "$PSScriptRoot\..\frontend"
try {
  & $flutter pub get; if ($LASTEXITCODE) { throw "flutter pub get failed" }
  if (-not $SkipTests) { & $flutter test; if ($LASTEXITCODE) { throw "flutter test failed" } }
  & $flutter build windows --release --build-name=$Version "--dart-define=API_BASE_URL=$ApiBaseUrl"
  if ($LASTEXITCODE) { throw "flutter build windows failed" }
} finally { Pop-Location }

Push-Location "$PSScriptRoot\..\installer\windows"
try {
  & $iscc "/DAppVersion=$Version" ERP_Procurement.iss
  if ($LASTEXITCODE) { throw "Inno Setup compile failed" }
} finally { Pop-Location }

Write-Host "Xong: installer\windows\output\ERP_Procurement_Setup.exe"
