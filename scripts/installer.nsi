; Per-user x64 app. Never touch the Electron product's shortcuts, CLSID, or project data.
Unicode true
RequestExecutionLevel user
!ifdef WEBVIEW_OFFLINE
  ; 微软完整安装程序已经压缩。单独存储，运行库可用时跳过提取。
  SetCompressor lzma
!else
  SetCompressor /SOLID lzma
!endif
SetCompressorDictSize 8
ManifestDPIAware true

!include MUI2.nsh
!include x64.nsh
!include LogicLib.nsh

!define PRODUCT "LogCatch Native"
; 更换图标时更新文件名，让 Shell 使用新的图标缓存键。
!define APP_ICON "LogCatch-LC-01.ico"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\LogCatchNative"
!define VERB "Software\Classes\*\shell\LogCatchNative"
!define DIRVERB "Software\Classes\Directory\shell\LogCatchNative"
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

!define MUI_LANGDLL_WINDOWTITLE "LogCatch Native"
!define MUI_LANGDLL_INFO "请选择安装语言 / Select setup language"
!insertmacro MUI_PAGE_WELCOME
!define MUI_LICENSEPAGE_CHECKBOX
!insertmacro MUI_PAGE_LICENSE "$(SetupAgreement)"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\LogCatchNative.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

LicenseLangString SetupAgreement 2052 "${WORK}\agreement.txt"
LicenseLangString SetupAgreement 1033 "${WORK}\agreement-en.txt"
LangString LanguageError 2052 "未能保存界面语言，请在偏好设置中修改。"
LangString LanguageError 1033 "Could not save the language. Change it in Preferences."
LangString OpenWith 1033 "Open with LogCatch Native"
LangString OpenWith 2052 "使用 LogCatch Native 打开"
LangString Require64 1033 "LogCatch Native requires 64-bit Windows."
LangString Require64 2052 "LogCatch Native 需要 64 位 Windows 系统。"
LangString AskClose 1033 "LogCatch Native is running. Close all windows of this installation and continue? Live capture and ongoing tasks will stop. Save your work first. Choose No to cancel installation."
LangString AskClose 2052 "LogCatch Native 正在运行。是否关闭此安装目录下的所有应用窗口并继续安装？实时采集和进行中的任务将停止，请先保存工作。选择“否”将取消安装。"
LangString CloseApp 1033 "Please close all LogCatch Native windows, then retry."
LangString CloseApp 2052 "请先关闭所有 LogCatch Native 窗口，再重试。"
LangString RuntimeCheck 1033 "Checking Microsoft Edge WebView2 Runtime..."
LangString RuntimeCheck 2052 "正在检查 Microsoft Edge WebView2 运行库…"
LangString RuntimeError 1033 "Cannot run the WebView2 prerequisite check. Please check your system and retry."
LangString RuntimeError 2052 "无法执行 WebView2 运行库检查，请检查系统环境后重试。"

Function .onInit
  ; 按当前用户的 Windows 显示语言预选，静默更新不覆盖应用语言。
  ${Unless} ${Silent}
    ; LANGID 低 10 位是主语言，简体和繁体中文均为 LANG_CHINESE。
    System::Call 'kernel32::GetUserDefaultUILanguage() i .r0'
    IntOp $0 $0 & 0x03FF
    ${If} $0 == 4
      StrCpy $LANGUAGE 2052
    ${Else}
      StrCpy $LANGUAGE 1033
    ${EndIf}
    !insertmacro MUI_LANGDLL_DISPLAY
  ${EndUnless}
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
  ; 先在安装器临时目录中运行检查，成功后才写入程序目录、卸载信息和快捷方式。
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=LogCatchNative.exe "${APP}"
  DetailPrint "$(RuntimeCheck)"
  StrCpy $1 ""
  IfSilent 0 +2
    StrCpy $1 "--quiet"
  !ifdef WEBVIEW_OFFLINE
    ClearErrors
    ExecWait '"$PLUGINSDIR\LogCatchNative.exe" --webview-check --quiet' $0
    IfErrors runtimeError
    StrCmp $0 0 runtimeReady
    StrCmp $0 126 0 runtimeError
    SetCompress off
    File /oname=MicrosoftEdgeWebView2RuntimeInstallerX64.exe "${WEBVIEW_OFFLINE}"
    SetCompress auto
    ClearErrors
    ExecWait '"$PLUGINSDIR\LogCatchNative.exe" --webview-offline $1 --lang=$LANGUAGE' $0
  !else
    ClearErrors
    ExecWait '"$PLUGINSDIR\LogCatchNative.exe" --webview-setup $1 --lang=$LANGUAGE' $0
  !endif
  IfErrors runtimeError
  StrCmp $0 0 runtimeReady
  SetErrorLevel $0
  Abort
  runtimeError:
    MessageBox MB_OK|MB_ICONSTOP "$(RuntimeError)" /SD IDOK
    SetErrorLevel 1
    Abort
  runtimeReady:
  ; 两种安装包共用检查。静默安装没有用户确认，不自动关闭应用。
  IfFileExists "$INSTDIR\LogCatchNative.exe" 0 appReady
  checkApp:
    ClearErrors
    ExecWait '"$PLUGINSDIR\LogCatchNative.exe" --install-check "$INSTDIR\LogCatchNative.exe"' $0
    IfErrors closeFailed
    StrCmp $0 0 appReady
    StrCmp $0 32 0 closeFailed
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$(AskClose)" /SD IDNO IDNO cancelInstall
    ClearErrors
    ExecWait '"$PLUGINSDIR\LogCatchNative.exe" --install-close "$INSTDIR\LogCatchNative.exe"' $0
    IfErrors closeFailed
    StrCmp $0 0 checkApp
  closeFailed:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(CloseApp)" /SD IDCANCEL IDRETRY checkApp
  cancelInstall:
    SetErrorLevel 1602
    Abort
  appReady:
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /oname=LogCatchNative.exe "${APP}"
  SetOutPath "$INSTDIR\licenses"
  File "${ROOT}\LICENSE"
  File "${ROOT}\NOTICE"
  File /oname=INSTALLER-AGREEMENT.en.txt "${ROOT}\INSTALLER-AGREEMENT.en.txt"
  File /oname=INSTALLER-AGREEMENT.txt "${ROOT}\INSTALLER-AGREEMENT.txt"
  File /oname=UnRAR-LICENSE.txt "${ROOT}\third_party\unrar\license.txt"
  File /oname=NSIS-COPYING.txt "${ROOT}\third_party\NSIS-COPYING.txt"
  File /oname=WebView2-NOTICE.txt "${ROOT}\third_party\WebView2-NOTICE.txt"
  File "${ROOT}\third_party\RE2-LICENSE.txt"
  File "${ROOT}\third_party\WebView2-LICENSE.txt"
  File /oname=nlohmann-LICENSE.MIT "${ROOT}\third_party\nlohmann\LICENSE.MIT"
  SetOutPath "$INSTDIR"
  File /oname=${APP_ICON} "${ROOT}\ui\assets\logcatch.ico"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\${APP_ICON}"
  WriteRegStr HKCU "${UNINSTALL}" "Publisher" "LogCatch contributors"
  WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1

  CreateShortcut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\LogCatchNative.exe" "" "$INSTDIR\${APP_ICON}" 0
  CreateShortcut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\LogCatchNative.exe" "" "$INSTDIR\${APP_ICON}" 0
  WriteRegStr HKCU "${VERB}" "" "$(OpenWith)"
  WriteRegStr HKCU "${DIRVERB}" "" "$(OpenWith)"
  WriteRegStr HKCU "${VERB}" "MultiSelectModel" "Player"
  WriteRegStr HKCU "${DIRVERB}" "MultiSelectModel" "Player"
  WriteRegStr HKCU "${VERB}" "Icon" "$INSTDIR\${APP_ICON}"
  WriteRegStr HKCU "${DIRVERB}" "Icon" "$INSTDIR\${APP_ICON}"
  WriteRegStr HKCU "${SERVER}\LocalServer32" "" '"$INSTDIR\LogCatchNative.exe" --shell'
  WriteRegStr HKCU "${VERB}\command" "DelegateExecute" "${CLSID}"
  WriteRegStr HKCU "${DIRVERB}\command" "DelegateExecute" "${CLSID}"
  WriteRegStr HKCU "${VERB}\command" "" '"$INSTDIR\LogCatchNative.exe" "%1"'
  WriteRegStr HKCU "${DIRVERB}\command" "" '"$INSTDIR\LogCatchNative.exe" "%1"'
  ; 完成安装后只合并语言选项，保留其他偏好。
  ${Unless} ${Silent}
    ClearErrors
    ExecWait '"$INSTDIR\LogCatchNative.exe" --install-language $LANGUAGE' $0
    ${If} ${Errors}
    ${OrIf} $0 != 0
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(LanguageError)"
    ${EndIf}
  ${EndUnless}
  ; 仅刷新本应用的快捷方式与可执行文件，不清空系统图标缓存。
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 5, w "$INSTDIR\LogCatchNative.exe", p 0)'
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 5, w "$DESKTOP\${PRODUCT}.lnk", p 0)'
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 5, w "$SMPROGRAMS\${PRODUCT}.lnk", p 0)'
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
    DeleteRegKey HKCU "${DIRVERB}"
    DeleteRegKey HKCU "${SERVER}"
    Delete "$DESKTOP\${PRODUCT}.lnk"
    Delete "$SMPROGRAMS\${PRODUCT}.lnk"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
  Delete "$INSTDIR\licenses\LICENSE"
  Delete "$INSTDIR\${APP_ICON}"
  Delete "$INSTDIR\licenses\NOTICE"
  Delete "$INSTDIR\licenses\INSTALLER-AGREEMENT.en.txt"
  Delete "$INSTDIR\licenses\INSTALLER-AGREEMENT.txt"
  Delete "$INSTDIR\licenses\UnRAR-LICENSE.txt"
  Delete "$INSTDIR\licenses\NSIS-COPYING.txt"
  Delete "$INSTDIR\licenses\WebView2-NOTICE.txt"
  Delete "$INSTDIR\licenses\RE2-LICENSE.txt"
  Delete "$INSTDIR\licenses\WebView2-LICENSE.txt"
  Delete "$INSTDIR\licenses\nlohmann-LICENSE.MIT"
  RMDir "$INSTDIR\licenses"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
