; Inno Setup script - VIETBANK PROCUREMENT 360 (Windows).
; Bien dich tren Windows 11 voi Inno Setup 6 (28/11/2026). Vietnamese.isl dong goi kem trong Languages\ (Inno Setup khong cai san).
; Bien dich: iscc /DAppVersion=0.2.0 /DSourceDir=..\..\frontend\build\windows\x64\runner\Release ERP_Procurement.iss
#ifndef AppVersion
  #define AppVersion "0.2.0"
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
