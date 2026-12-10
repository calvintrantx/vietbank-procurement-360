; Inno Setup script - VIETBANK PROCUREMENT 360 (Windows).
; Bien dich tren Windows 11 voi Inno Setup 6 (28/11/2026). Vietnamese.isl dong goi kem trong Languages\ (Inno Setup khong cai san).
; Bien dich: iscc /DAppVersion=0.2.0 /DSourceDir=..\..\frontend\build\windows\x64\runner\Release ERP_Procurement.iss
#ifndef AppVersion
  #define AppVersion "0.2.0"
#endif
;
; May chu theo noi cai dat (vd. VB Floor 10). Ghi tep {app}\vbp360_site.json, ung dung doc khi mo (khong can build lai):
;   Luc bien dich : iscc /DSiteServers="VB Floor 10=10.1.2.3" /DSiteDefault="VB Floor 10" ERP_Procurement.iss
;   Luc cai dat   : ERP_Procurement_Setup.exe /SERVER="VB Floor 10=10.1.2.3"   (them /SERVERDEFAULT="..." neu nhieu may chu)
; Tham so luc cai dat thang gia tri luc bien dich. Khong co ca hai: khong ghi tep (dung dia chi build san trong ung dung).
#ifndef SiteServers
  #define SiteServers ""
#endif
#ifndef SiteDefault
  #define SiteDefault ""
#endif
#ifndef SourceDir
  #define SourceDir "..\..\frontend\build\windows\x64\runner\Release"
#endif

[Setup]
AppId={{B7D1B0C4-6B0E-4B5E-9C61-5E0F6C2A7A11}
AppName=VIETBANK PROCUREMENT 360
AppVersion={#AppVersion}
AppPublisher=Designed by Calvin Tran
VersionInfoVersion={#AppVersion}
DefaultDirName={autopf}\VIETBANK PROCUREMENT 360
DefaultGroupName=VIETBANK PROCUREMENT 360
OutputBaseFilename=ERP_Procurement_Setup
OutputDir=output
SetupIconFile=..\..\frontend\windows\runner\resources\app_icon.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
; Cho phep cai rieng cho nguoi dung hien tai (khong can quyen Admin): chon trong hop thoai hoac /CURRENTUSER
PrivilegesRequiredOverridesAllowed=dialog commandline
CloseApplications=yes
UninstallDisplayIcon={app}\ERP_Procurement.exe
UninstallDisplayName=VIETBANK PROCUREMENT 360
DisableProgramGroupPage=no

[Languages]
Name: "vietnamese"; MessagesFile: "Languages\Vietnamese.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\VIETBANK PROCUREMENT 360"; Filename: "{app}\ERP_Procurement.exe"
Name: "{group}\{cm:UninstallProgram,VIETBANK PROCUREMENT 360}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\VIETBANK PROCUREMENT 360"; Filename: "{app}\ERP_Procurement.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\ERP_Procurement.exe"; Description: "{cm:LaunchProgram,VIETBANK PROCUREMENT 360}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: files; Name: "{app}\vbp360_site.json"

[Code]
{ Bo ky tu co the lam hong JSON / dong lenh; dia chi may chu chi gom chu, so, . : - / = ; va khoang trang. }
function CleanServerSpec(const S: String): String;
var
  I: Integer;
  C: Char;
begin
  Result := '';
  for I := 1 to Length(S) do
  begin
    C := S[I];
    if ((C >= 'a') and (C <= 'z')) or ((C >= 'A') and (C <= 'Z')) or ((C >= '0') and (C <= '9')) or
       (C = '.') or (C = ':') or (C = '-') or (C = '/') or (C = '=') or (C = ';') or (C = ' ') or (C = '_') then
      Result := Result + C;
  end;
  Result := Trim(Result);
end;

procedure WriteSiteConfig();
var
  Servers, Def, Json: String;
begin
  Servers := CleanServerSpec(ExpandConstant('{param:SERVER|{#SiteServers}}'));
  Def := CleanServerSpec(ExpandConstant('{param:SERVERDEFAULT|{#SiteDefault}}'));
  if Servers = '' then
    exit;
  { Mot may chu: may chu do la mac dinh. }
  if Def = '' then
  begin
    Def := Servers;
    if Pos(';', Def) > 0 then
      Def := Copy(Def, 1, Pos(';', Def) - 1);
  end;
  Json := '{"presets": "' + Servers + '", "default": "' + Def + '"}';
  if not SaveStringToFile(ExpandConstant('{app}\vbp360_site.json'), Json, False) then
    Log('Khong ghi duoc vbp360_site.json');
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
    WriteSiteConfig();
end;
