; Per-user x64 app. Never touch the Electron product's shortcuts, CLSID, or project data.
Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 8
ManifestDPIAware true

!include MUI2.nsh
!include x64.nsh
!include LogicLib.nsh

!define PRODUCT "LogCatch Native"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\LogCatchNative"
!define VERB "Software\Classes\*\shell\LogCatchNative"
!define CLSID "{1C061C43-2385-4F96-85D0-17C1A1125CF9}"
!define SERVER "Software\Classes\CLSID\${CLSID}"
!define MUI_ICON "${WORK}\setup.ico"
!define MUI_UNICON "${WORK}\setup.ico"
!define MUI_ABORTWARNING

Name "${PRODUCT}"
OutFile "${SETUP}"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT}"
BrandingText "${PRODUCT} ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "${PRODUCT}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "FileDescription" "${PRODUCT} Setup (x64)"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Copyright 2026 LogCatch contributors"

!insertmacro MUI_PAGE_WELCOME
!define MUI_LICENSEPAGE_CHECKBOX
!insertmacro MUI_PAGE_LICENSE "${WORK}\agreement.txt"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\LogCatchNative.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

LangString OpenWith 1033 "Open with LogCatch Native"
LangString OpenWith 2052 "使用 LogCatch Native 打开"
LangString Require64 1033 "LogCatch Native requires 64-bit Windows."
LangString Require64 2052 "LogCatch Native 需要 64 位 Windows 系统。"
LangString CloseApp 1033 "Please close all LogCatch Native windows, then retry."
LangString CloseApp 2052 "请先关闭所有 LogCatch Native 窗口，再重试。"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "$(Require64)" /SD IDOK
    Abort
  ${EndIf}
  SetRegView 64
  ; 与更新器使用同一注册表项。升级时沿用用户上次选择的安装路径。
  ReadRegStr $0 HKCU "${UNINSTALL}" "InstallLocation"
  ${If} $0 != ""
    StrCpy $INSTDIR "$0"
  ${EndIf}
FunctionEnd

Section "LogCatch Native"
  SetShellVarContext current
  SetRegView 64
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /oname=LogCatchNative.exe "${APP}"
  SetOutPath "$INSTDIR\licenses"
  File "${ROOT}\LICENSE"
  File "${ROOT}\NOTICE"
  File "${ROOT}\third_party\RE2-LICENSE.txt"
  File "${ROOT}\third_party\WebView2-LICENSE.txt"
  File /oname=nlohmann-LICENSE.MIT "${ROOT}\third_party\nlohmann\LICENSE.MIT"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\LogCatchNative.exe"
  WriteRegStr HKCU "${UNINSTALL}" "Publisher" "LogCatch contributors"
  WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1

  CreateShortcut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\LogCatchNative.exe"
  CreateShortcut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\LogCatchNative.exe"
  WriteRegStr HKCU "${VERB}" "" "$(OpenWith)"
  WriteRegStr HKCU "${VERB}" "MultiSelectModel" "Player"
  WriteRegStr HKCU "${VERB}" "Icon" "$INSTDIR\LogCatchNative.exe"
  WriteRegStr HKCU "${SERVER}\LocalServer32" "" '"$INSTDIR\LogCatchNative.exe" --shell'
  WriteRegStr HKCU "${VERB}\command" "DelegateExecute" "${CLSID}"
  WriteRegStr HKCU "${VERB}\command" "" '"$INSTDIR\LogCatchNative.exe" "%1"'
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  retry:
    ClearErrors
    Delete "$INSTDIR\LogCatchNative.exe"
    ${If} ${Errors}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(CloseApp)" /SD IDCANCEL IDRETRY retry
      Abort
    ${EndIf}

  ; An older copy's uninstaller must leave the new location's registration intact.
  ReadRegStr $0 HKCU "${UNINSTALL}" "InstallLocation"
  ${If} $0 == "$INSTDIR"
    DeleteRegKey HKCU "${UNINSTALL}"
    DeleteRegKey HKCU "${VERB}"
    DeleteRegKey HKCU "${SERVER}"
    Delete "$DESKTOP\${PRODUCT}.lnk"
    Delete "$SMPROGRAMS\${PRODUCT}.lnk"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
  Delete "$INSTDIR\licenses\LICENSE"
  Delete "$INSTDIR\licenses\NOTICE"
  Delete "$INSTDIR\licenses\RE2-LICENSE.txt"
  Delete "$INSTDIR\licenses\WebView2-LICENSE.txt"
  Delete "$INSTDIR\licenses\nlohmann-LICENSE.MIT"
  RMDir "$INSTDIR\licenses"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
