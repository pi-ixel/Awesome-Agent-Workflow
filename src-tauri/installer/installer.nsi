; Based on tauri-cli-v2.12.3, MIT/Apache-2.0.
; https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.12.3/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi
; Shared AAW installation/update UI; preserve /UPDATE overwrite semantics.
Unicode true
ManifestDPIAware true
; Add in `dpiAwareness` `PerMonitorV2` to manifest for Windows 10 1607+ (note this should not affect lower versions since they should be able to ignore this and pick up `dpiAware` `true` set by `ManifestDPIAware true`)
; Currently undocumented on NSIS's website but is in the Docs folder of source tree, see
; https://github.com/kichik/nsis/blob/5fc0b87b819a9eec006df4967d08e522ddd651c9/Docs/src/attributes.but#L286-L300
; https://github.com/tauri-apps/tauri/pull/10106
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Full installers use zlib with or without cached components. build-delta.py sets LZMA:23 for updates.
  !ifdef AAW_COMPONENT_CACHE
    !ifndef AAW_DELTA
      !define AAW_USE_COMPONENTS
    !endif
  !endif
  !ifndef AAW_DELTA
    SetCompressor zlib
  !else
    SetCompressor /SOLID "{{compression}}"
    !if "{{compression}}" == "lzma"
      SetCompressorDictSize 16
    !endif
  !endif
!endif

; Keep above !include to stay ahead of any plugin command
; see https://github.com/tauri-apps/tauri/pull/15422#discussion_r3289239624
{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{/if}}

!define MUI_BGCOLOR "F7F7F5"
!define MUI_TEXTCOLOR "202020"
!define MUI_INSTFILESPAGE_COLORS "202020 F7F7F5"
!define MUI_CUSTOMFUNCTION_ABORT AawAbort
!define MUI_HEADERIMAGE_RIGHT
!include MUI2.nsh
!include nsDialogs.nsh
!include WinMessages.nsh
SetFont "Microsoft YaHei UI" 10
ShowInstDetails nevershow
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "utils.nsh"
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "Win\RestartManager.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define WEBVIEW2APPGUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define AAW_EXPLORER_VERB "Software\Classes\Directory\shell\AAWDesktop.OpenProject"
!define AAW_EXPLORER_COMMAND '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" --open-project $\"%1$\"'
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ADDITIONALPLUGINSPATH "{{additional_plugins_path}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

Var PassiveMode
Var UpdateMode
Var NoShortcutMode
Var WixMode
Var OldMainBinaryName
Var AawDialog
Var AawPathInput
Var AawMore
Var AawDesktopControl
Var AawDesktopShortcut
Var AawLaunchControl
Var AawLaunch
Var AawInstalling
Var AawFont
Var AawTitleFont
Var AawLogPath
Var AawInner
Var AawProgressPath
Var AawStage
Var AawShellArgs
Var AawPrimaryLabel
Var AawPrimary

Function AawWriteLog
  Exch $0
  Push $1
  CreateDirectory "$LOCALAPPDATA\${BUNDLEID}\updates"
  StrCpy $AawLogPath "$LOCALAPPDATA\${BUNDLEID}\updates\setup-last.log"
  FileOpen $1 $AawLogPath a
  FileSeek $1 0 END
  FileWrite $1 "$0$\r$\n"
  FileClose $1
  Pop $1
  Pop $0
FunctionEnd

Function AawSkin
  SetCtlColors $HWNDPARENT 202020 F7F7F5
  GetDlgItem $0 $HWNDPARENT 1
  System::Call 'uxtheme::SetWindowTheme(p r0, w " ", w " ")'
  SetCtlColors $0 FFFFFF 202020
  GetDlgItem $0 $HWNDPARENT 2
  SetCtlColors $0 606060 F7F7F5
FunctionEnd

Function AawHome
  ; Native pages only bootstrap WebView2; the shared shell owns install choices.
  Abort
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "安装 AAW Desktop" "Awesome Agent Workspace · ${VERSION}"
  nsDialogs::Create 1018
  Pop $AawDialog
  SetCtlColors $AawDialog 202020 F7F7F5
  Call AawSkin
  CreateFont $AawFont "Microsoft YaHei UI" 10
  CreateFont $AawTitleFont "Microsoft YaHei UI" 14 600
  ${NSD_CreateLabel} 0 5u 100% 22u "让想法，从这里开始。"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $AawTitleFont 1
  SetCtlColors $0 202020 F7F7F5
  ${NSD_CreateLabel} 0 33u 100% 14u "安装位置"
  Pop $0
  SetCtlColors $0 606060 F7F7F5
  ${NSD_CreateDirRequest} 0 51u 240u 20u "$INSTDIR"
  Pop $AawPathInput
  ${NSD_CreateBrowseButton} 248u 51u 52u 20u "更改"
  Pop $0
  ${NSD_OnClick} $0 AawBrowse
  ${NSD_CreateLink} 0 83u 100u 16u "更多选项"
  Pop $0
  SetCtlColors $0 606060 F7F7F5
  ${NSD_OnClick} $0 AawToggleMore
  ${NSD_CreateCheckbox} 0 96u 200u 16u "创建桌面快捷方式"
  Pop $AawDesktopControl
  SetCtlColors $AawDesktopControl 606060 F7F7F5
  ${NSD_SetState} $AawDesktopControl $AawDesktopShortcut
  ShowWindow $AawDesktopControl ${SW_HIDE}
  StrCpy $AawMore 0
  GetDlgItem $0 $HWNDPARENT 1
  ShowWindow $0 ${SW_HIDE}
  ${NSD_CreateButton} 220u 114u 80u 22u "安装"
  Pop $AawPrimary
  ${NSD_OnClick} $AawPrimary AawInstallClick
  StrCpy $AawPrimaryLabel "安装"
  ${NSD_OnNotify} $AawPrimary AawPrimaryDraw
  GetDlgItem $0 $HWNDPARENT 3
  ShowWindow $0 ${SW_HIDE}
  nsDialogs::Show
FunctionEnd

Function AawInstallClick
  Pop $0
  SendMessage $HWNDPARENT ${WM_COMMAND} 1 0
FunctionEnd

; Keep a real keyboard-accessible button, but paint its primary action in AAW ink.
Function AawPrimaryDraw
  Pop $0
  Pop $1
  Pop $2
  ${If} $1 = -12
    System::Call '*$2(p,p,i,i.r3,p.r4,i.r5,i.r6,i.r7,i.r8,p,i.r9)'
    ${If} $3 = 1
      System::Call 'gdi32::CreateSolidBrush(i 0x202020) p .r1'
      System::Call '*(i r5,i r6,i r7,i r8) p .r2'
      System::Call 'user32::FillRect(p r4,p r2,p r1)'
      System::Call 'gdi32::SetBkMode(p r4,i 1)'
      System::Call 'gdi32::SetTextColor(p r4,i 0xFFFFFF)'
      System::Call 'user32::DrawTextW(p r4,w "$AawPrimaryLabel",i -1,p r2,i 0x25)'
      IntOp $9 $9 & 0x10
      ${If} $9 != 0
        System::Call 'user32::DrawFocusRect(p r4,p r2)'
      ${EndIf}
      System::Call 'gdi32::DeleteObject(p r1)'
      System::Free $2
      !insertmacro NSD_Return 4
    ${EndIf}
  ${EndIf}
FunctionEnd

Function AawBrowse
  Pop $0
  ${NSD_GetText} $AawPathInput $0
  nsDialogs::SelectFolderDialog "选择安装位置" "$0"
  Pop $0
  ${If} $0 != error
    ${NSD_SetText} $AawPathInput "$0"
  ${EndIf}
FunctionEnd

Function AawToggleMore
  Pop $0
  ${If} $AawMore = 0
    StrCpy $AawMore 1
    ShowWindow $AawDesktopControl ${SW_SHOW}
    ${NSD_SetText} $0 "收起选项"
  ${Else}
    StrCpy $AawMore 0
    ShowWindow $AawDesktopControl ${SW_HIDE}
    ${NSD_SetText} $0 "更多选项"
  ${EndIf}
FunctionEnd

Function AawHomeLeave
  ${NSD_GetText} $AawPathInput $INSTDIR
  ${If} $INSTDIR == ""
    MessageBox MB_ICONEXCLAMATION "请选择安装位置。"
    Abort
  ${EndIf}
  ${NSD_GetState} $AawDesktopControl $AawDesktopShortcut
FunctionEnd

Function AawProgressShow
  StrCpy $AawInstalling 1
  GetDlgItem $0 $HWNDPARENT 1
  ShowWindow $0 ${SW_SHOW}
  Call AawSkin
  ${If} $UpdateMode = 1
    !insertmacro MUI_HEADER_TEXT "正在更新 AAW Desktop" "${VERSION} · 完成后将自动打开工作区"
  ${Else}
    !insertmacro MUI_HEADER_TEXT "正在安装 AAW Desktop" "${VERSION} · 请稍候，安装期间请勿关闭窗口"
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 2
  EnableWindow $0 0
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 1
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 3
  ShowWindow $0 ${SW_HIDE}
  System::Call 'user32::GetSystemMenu(p $HWNDPARENT, i 0) p .r0'
  System::Call 'user32::EnableMenuItem(p r0, i 0xF060, i 1)'
  ; Keep NSIS's real progress, without the technical file-operation stream.
  FindWindow $1 "#32770" "" $HWNDPARENT
  SetCtlColors $1 202020 F7F7F5
  GetDlgItem $0 $1 1016
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $1 1027
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $1 1006
  ShowWindow $0 ${SW_HIDE}
  System::Call '*(i,i,i,i) p .r0'
  System::Call 'user32::GetClientRect(p r1,p r0)'
  System::Call '*$0(i,i,i.r4,i.r5)'
  System::Free $0
  IntOp $5 $5 / 2
  GetDlgItem $0 $1 1004
  System::Call 'uxtheme::SetWindowTheme(p r0,w " ",w " ")'
  SendMessage $0 0x0409 0 0x202020
  SendMessage $0 0x2001 0 0xE3E3E1
  System::Call 'user32::SetWindowPos(p r0,p 0,i 0,i r5,i r4,i 8,i 0x14)'
  IntOp $5 $5 - 44
  System::Call 'user32::CreateWindowExW(i 0,w "STATIC",w "正在准备你的工作区…",i 0x50000001,i 0,i r5,i r4,i 32,p r1,p 0,p 0,p 0) p .r0'
  SendMessage $0 ${WM_SETFONT} $AawFont 1
  SetCtlColors $0 606060 F7F7F5
  Push "Starting AAW Desktop ${VERSION}; destination=$INSTDIR; update=$UpdateMode"
  Call AawWriteLog
FunctionEnd

Function AawProgressLeave
  IfAbort 0 +2
    Call AawInstallFailure
  StrCpy $AawInstalling 0
  GetDlgItem $0 $HWNDPARENT 1
  ShowWindow $0 ${SW_SHOW}
  System::Call 'user32::GetSystemMenu(p $HWNDPARENT, i 0) p .r0'
  System::Call 'user32::EnableMenuItem(p r0, i 0xF060, i 0)'
FunctionEnd

Function AawAbort
  ${If} $AawInstalling = 1
    Abort
  ${EndIf}
FunctionEnd

Function AawFinish
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "安装完成" "AAW Desktop ${VERSION}"
  nsDialogs::Create 1018
  Pop $AawDialog
  SetCtlColors $AawDialog 202020 F7F7F5
  Call AawSkin
  ${NSD_CreateLabel} 0 12u 100% 24u "欢迎回到你的工作区。"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $AawTitleFont 1
  SetCtlColors $0 202020 F7F7F5
  ${NSD_CreateLabel} 0 48u 100% 30u "$INSTDIR"
  Pop $0
  SetCtlColors $0 606060 F7F7F5
  ${NSD_CreateCheckbox} 0 95u 100% 18u "打开 AAW Desktop"
  Pop $AawLaunchControl
  SetCtlColors $AawLaunchControl 202020 F7F7F5
  ${NSD_SetState} $AawLaunchControl 1
  GetDlgItem $0 $HWNDPARENT 1
  ${NSD_SetText} $0 "完成"
  nsDialogs::Show
FunctionEnd

Function AawFinishLeave
  ${NSD_GetState} $AawLaunchControl $AawLaunch
  ${If} $AawLaunch = 1
    Call RunMainBinary
  ${EndIf}
FunctionEnd

Function AawInstallFailure
  StrCpy $AawInstalling 0
  System::Call 'user32::GetSystemMenu(p $HWNDPARENT, i 0) p .r0'
  System::Call 'user32::EnableMenuItem(p r0, i 0xF060, i 0)'
  SetErrorLevel 1
  Push "Installation failed. No automatic launch. Check file access and free disk space."
  Call AawWriteLog
  ; The independent helper shows its shared recovery surface for automatic updates.
  ${If} $PassiveMode = 1
    Quit
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "安装未完成" "AAW Desktop ${VERSION}"
  nsDialogs::Create 1018
  Pop $AawDialog
  SetCtlColors $AawDialog 202020 F7F7F5
  ${NSD_CreateLabel} 0 12u 100% 36u "请确认应用已关闭、安装位置可写且磁盘空间充足。"
  Pop $0
  SetCtlColors $0 606060 F7F7F5
  ${NSD_CreateButton} 0 75u 80u 22u "查看日志"
  Pop $0
  ${NSD_OnClick} $0 AawOpenLog
  ${NSD_CreateButton} 220u 75u 80u 22u "重试"
  Pop $0
  ${NSD_OnClick} $0 AawRetry
  StrCpy $AawPrimaryLabel "重试"
  ${NSD_OnNotify} $0 AawPrimaryDraw
  GetDlgItem $0 $HWNDPARENT 1
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 2
  EnableWindow $0 1
  ShowWindow $0 ${SW_SHOW}
  ${NSD_SetText} $0 "关闭"
  nsDialogs::Show
  Quit
FunctionEnd

Function AawOpenLog
  Pop $0
  ExecShell "open" "$AawLogPath"
FunctionEnd

Function AawRetry
  Pop $0
  Exec '$\"$EXEPATH$\" /D=$INSTDIR'
  Quit
FunctionEnd

Name "${PRODUCTNAME}"
BrandingText "Awesome Agent Workspace"
OutFile "${OUTFILE}"

; We don't actually use this value as default install path,
; it's just for nsis to append the product name folder in the directory selector
; https://nsis.sourceforge.io/Reference/InstallDir
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

# additional plugins
!addplugindir "${ADDITIONALPLUGINSPATH}"

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

; Handle install mode, `perUser`, `perMachine` or `both`
!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  !define MULTIUSER_INSTALLMODE_COMMANDLINE
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_INSTALLMODE_FUNCTION RestorePreviousInstallLocation
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

; Installer icon
!if "${INSTALLERICON}" != ""
  !define MUI_ICON "${INSTALLERICON}"
!endif

; Installer sidebar image
!if "${SIDEBARIMAGE}" != ""
  !define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
!endif

; Enable header images for installer and uninstaller pages when either image is configured.
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!else if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE
!endif

; Installer header image
!if "${HEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_BITMAP "${HEADERIMAGE}"
!endif

; Uninstaller header image
!if "${UNINSTALLERHEADERIMAGE}" != ""
  !define MUI_HEADERIMAGE_UNBITMAP "${UNINSTALLERHEADERIMAGE}"
!endif

; Uninstaller icon
!if "${UNINSTALLERICON}" != ""
  !define MUI_UNICON "${UNINSTALLERICON}"
!endif

; Define registry key to store installer language
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

; Installer pages, must be ordered as they appear
; 1. Welcome Page
Page custom AawHome AawHomeLeave

; 2. License Page (if defined)
!if "${LICENSE}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!endif

; 3. Install mode (if it is set to `both`)
!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
!endif

; 4. Custom page to ask user if he wants to reinstall/uninstall
;    only if a previous installation was detected
Var ReinstallPageCheck
Page custom PageReinstall PageLeaveReinstall
Function PageReinstall
  ; Existing NSIS installations use overwrite, just like /UPDATE. No extra wizard.
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "UninstallString"
  ${If} $0 != ""
    Abort
  ${EndIf}
  ; Uninstall previous WiX installation if exists.
  ;
  ; A WiX installer stores the installation info in registry
  ; using a UUID and so we have to loop through all keys under
  ; `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall`
  ; and check if `DisplayName` and `Publisher` keys match ${PRODUCTNAME} and ${MANUFACTURER}
  ;
  ; This has a potential issue that there maybe another installation that matches
  ; our ${PRODUCTNAME} and ${MANUFACTURER} but wasn't installed by our WiX installer,
  ; however, this should be fine since the user will have to confirm the uninstallation
  ; and they can chose to abort it if doesn't make sense.
  StrCpy $0 0
  wix_loop:
    EnumRegKey $1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" wix_loop_done ; Exit loop if there is no more keys to loop on
    IntOp $0 $0 + 1
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "Publisher"
    StrCmp "$R0$R1" "${PRODUCTNAME}${MANUFACTURER}" 0 wix_loop
    ReadRegStr $R0 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    ${StrCase} $R1 $R0 "L"
    ${StrLoc} $R0 $R1 "msiexec" ">"
    StrCmp $R0 0 0 wix_loop_done
    StrCpy $WixMode 1
    StrCpy $R6 "SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$1"
    Goto compare_version
  wix_loop_done:

  ; Check if there is an existing installation, if not, abort the reinstall page
  ReadRegStr $R0 SHCTX "${UNINSTKEY}" ""
  ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
  ${IfThen} "$R0$R1" == "" ${|} Abort ${|}

  ; Compare this installar version with the existing installation
  ; and modify the messages presented to the user accordingly
  compare_version:
  StrCpy $R4 "$(older)"
  ${If} $WixMode = 1
    ReadRegStr $R0 HKLM "$R6" "DisplayVersion"
  ${Else}
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${EndIf}
  ${IfThen} $R0 == "" ${|} StrCpy $R4 "$(unknown)" ${|}

  nsis_tauri_utils::SemverCompare "${VERSION}" $R0
  Pop $R0
  ; Reinstalling the same version
  ${If} $R0 = 0
    StrCpy $R1 "$(alreadyInstalledLong)"
    StrCpy $R2 "$(addOrReinstall)"
    StrCpy $R3 "$(uninstallApp)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseMaintenanceOption)"
  ; Upgrading
  ${ElseIf} $R0 = 1
    StrCpy $R1 "$(olderOrUnknownVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    StrCpy $R3 "$(dontUninstall)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  ; Downgrading
  ${ElseIf} $R0 = -1
    StrCpy $R1 "$(newerVersionInstalled)"
    StrCpy $R2 "$(uninstallBeforeInstalling)"
    !if "${ALLOWDOWNGRADES}" == "true"
      StrCpy $R3 "$(dontUninstall)"
    !else
      StrCpy $R3 "$(dontUninstallDowngrade)"
    !endif
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(choowHowToInstall)"
  ${Else}
    Abort
  ${EndIf}

  ; Skip showing the page if passive
  ;
  ; Note that we don't call this earlier at the beginning
  ; of this function because we need to populate some variables
  ; related to current installed version if detected and whether
  ; we are downgrading or not.
  ${If} $PassiveMode = 1
    Call PageLeaveReinstall
  ${Else}
    nsDialogs::Create 1018
    Pop $R4
    ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

    ${NSD_CreateLabel} 0 0 100% 24u $R1
    Pop $R1

    ${NSD_CreateRadioButton} 30u 50u -30u 8u $R2
    Pop $R2
    ${NSD_OnClick} $R2 PageReinstallUpdateSelection

    ${NSD_CreateRadioButton} 30u 70u -30u 8u $R3
    Pop $R3
    ; Disable this radio button if downgrading and downgrades are disabled
    !if "${ALLOWDOWNGRADES}" == "false"
      ${IfThen} $R0 = -1 ${|} EnableWindow $R3 0 ${|}
    !endif
    ${NSD_OnClick} $R3 PageReinstallUpdateSelection

    ; Check the first radio button if this the first time
    ; we enter this page or if the second button wasn't
    ; selected the last time we were on this page
    ${If} $ReinstallPageCheck <> 2
      SendMessage $R2 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${Else}
      SendMessage $R3 ${BM_SETCHECK} ${BST_CHECKED} 0
    ${EndIf}

    ${NSD_SetFocus} $R2
    nsDialogs::Show
  ${EndIf}
FunctionEnd
Function PageReinstallUpdateSelection
  ${NSD_GetState} $R2 $R1
  ${If} $R1 == ${BST_CHECKED}
    StrCpy $ReinstallPageCheck 1
  ${Else}
    StrCpy $ReinstallPageCheck 2
  ${EndIf}
FunctionEnd
Function PageLeaveReinstall
  ${NSD_GetState} $R2 $R1

  ; If migrating from Wix, always uninstall
  ${If} $WixMode = 1
    Goto reinst_uninstall
  ${EndIf}

  ; In update mode, always proceeds without uninstalling
  ${If} $UpdateMode = 1
    Goto reinst_done
  ${EndIf}

  ; $R0 holds whether same(0)/upgrading(1)/downgrading(-1) version
  ; $R1 holds the radio buttons state:
  ;   1 => first choice was selected
  ;   0 => second choice was selected
  ${If} $R0 = 0 ; Same version, proceed
    ${If} $R1 = 1              ; User chose to add/reinstall
      Goto reinst_done
    ${Else}                    ; User chose to uninstall
      Goto reinst_uninstall
    ${EndIf}
  ${ElseIf} $R0 = 1 ; Upgrading
    ${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    ${EndIf}
  ${ElseIf} $R0 = -1 ; Downgrading
    ${If} $R1 = 1              ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done         ; User chose NOT to uninstall
    ${EndIf}
  ${EndIf}

  reinst_uninstall:
    HideWindow
    ClearErrors

    ${If} $WixMode = 1
      ReadRegStr $R1 HKLM "$R6" "UninstallString"
      ExecWait '$R1' $0
    ${Else}
      ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
      ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
      ${IfThen} $UpdateMode = 1 ${|} StrCpy $R1 "$R1 /UPDATE" ${|} ; append /UPDATE
      ${IfThen} $PassiveMode = 1 ${|} StrCpy $R1 "$R1 /P" ${|} ; append /P
      StrCpy $R1 "$R1 _?=$4" ; append uninstall directory
      ExecWait '$R1' $0
    ${EndIf}

    BringToFront

    ${IfThen} ${Errors} ${|} StrCpy $0 2 ${|} ; ExecWait failed, set fake exit code

    ${If} $0 <> 0
    ${OrIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      ; User cancelled wix uninstaller? return to select un/reinstall page
      ${If} $WixMode = 1
      ${AndIf} $0 = 1602
        Abort
      ${EndIf}

      ; User cancelled NSIS uninstaller? return to select un/reinstall page
      ${If} $0 = 1
        Abort
      ${EndIf}

      ; Other errors? show generic error message and return to select un/reinstall page
      MessageBox MB_ICONEXCLAMATION "$(unableToUninstall)"
      Abort
    ${EndIf}

    ; The NSIS uninstaller was run in place (`_?=`), so it cannot delete itself
    ; and the install directory, clean them up here once the uninstall succeeded
    ; https://nsis.sourceforge.io/Docs/Chapter3.html#:~:text=path%20contains%20spaces.-,3.2.3%20Examples,-installer.exe%20/NCRC
    ${If} $WixMode = 0
    ${AndIf} $4 != ""
      Delete "$4\uninstall.exe"
      RMDir "$4"
    ${EndIf}
  reinst_done:
FunctionEnd

; Directory selection is part of the compact home page.

; 6. Start menu shortcut page
Var AppStartMenuFolder
!if "${STARTMENUFOLDER}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !define MUI_STARTMENUPAGE_DEFAULTFOLDER "${STARTMENUFOLDER}"
!else
  !define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!endif
!insertmacro MUI_PAGE_STARTMENU Application $AppStartMenuFolder

; 7. Installation page
!define MUI_PAGE_CUSTOMFUNCTION_SHOW AawProgressShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE AawProgressLeave
!insertmacro MUI_PAGE_INSTFILES

; 8. Finish page
;
; Don't auto jump to finish page after installation page,
; because the installation page has useful info that can be used debug any issues with the installer.
; Use show readme button in the finish page as a button create a desktop shortcut
; Show run app after installation.
Page custom AawFinish AawFinishLeave

Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; Uninstaller Pages
; 1. Confirm uninstall page
Var DeleteAppDataCheckbox
Var DeleteAppDataCheckboxState
!define /ifndef WS_EX_LAYOUTRTL         0x00400000
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow
Function un.ConfirmShow ; Add add a `Delete app data` check box
  ; $1 inner dialog HWND
  ; $2 window DPI
  ; $3 style
  ; $4 x
  ; $5 y
  ; $6 width
  ; $7 height
  FindWindow $1 "#32770" "" $HWNDPARENT ; Find inner dialog
  System::Call "user32::GetDpiForWindow(p r1) i .r2"
  ${If} $(^RTL) = 1
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE} | ${WS_EX_LAYOUTRTL}"
    IntOp $4 50 * $2
  ${Else}
    StrCpy $3 "${__NSD_CheckBox_EXSTYLE}"
    IntOp $4 0 * $2
  ${EndIf}
  IntOp $5 100 * $2
  IntOp $6 400 * $2
  IntOp $7 25 * $2
  IntOp $4 $4 / 96
  IntOp $5 $5 / 96
  IntOp $6 $6 / 96
  IntOp $7 $7 / 96
  System::Call 'user32::CreateWindowEx(i r3, w "${__NSD_CheckBox_CLASS}", w "$(deleteAppData)", i ${__NSD_CheckBox_STYLE}, i r4, i r5, i r6, i r7, p r1, i0, i0, i0) i .s'
  Pop $DeleteAppDataCheckbox
  SendMessage $HWNDPARENT ${WM_GETFONT} 0 0 $1
  SendMessage $DeleteAppDataCheckbox ${WM_SETFONT} $1 1
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE un.ConfirmLeave
Function un.ConfirmLeave
  SendMessage $DeleteAppDataCheckbox ${BM_GETCHECK} 0 0 $DeleteAppDataCheckboxState
FunctionEnd
!define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive
!insertmacro MUI_UNPAGE_CONFIRM

; 2. Uninstalling Page
!insertmacro MUI_UNPAGE_INSTFILES

;Languages
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

Function .onInit
  StrCpy $AawInner 0
  ${GetOptions} $CMDLINE "/AAW-INNER" $0
  ${IfNot} ${Errors}
    StrCpy $AawInner 1
  ${EndIf}
  ReadEnvStr $AawProgressPath "AAW_INSTALL_PROGRESS"
  CreateFont $AawFont "Microsoft YaHei UI" 10
  CreateFont $AawTitleFont "Microsoft YaHei UI" 14 600
  StrCpy $AawDesktopShortcut 1
  StrCpy $AawLaunch 1
  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

  !insertmacro SetContext

  ${If} $INSTDIR == "${PLACEHOLDER_INSTALL_DIR}"
    ; Set default install location
    !if "${INSTALLMODE}" == "perMachine"
      ${If} ${RunningX64}
        !if "${ARCH}" == "x64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else if "${ARCH}" == "arm64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else
          StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
        !endif
      ${Else}
        StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
      ${EndIf}
    !else if "${INSTALLMODE}" == "currentUser"
      StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
    !endif

    Call RestorePreviousInstallLocation
  ${EndIf}


  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
  !endif

  ; Abort downgrades if they are disabled, in the modes that skip the reinstall page choice:
  ; silent, passive and update
  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
    nsis_tauri_utils::SemverCompare "${VERSION}" $R0
    Pop $R0
    ; If downgrading
    ${If} $R0 = -1
      ${If} ${Silent}
        System::Call 'kernel32::AttachConsole(i -1)i.r0'
        ${If} $0 <> 0
          System::Call 'kernel32::GetStdHandle(i -11)i.r0'
          System::call 'kernel32::SetConsoleTextAttribute(i r0, i 0x0004)' ; set red color
          FileWrite $0 "$(silentDowngrades)"
        ${EndIf}
      ${Else}
        MessageBox MB_ICONSTOP "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif
  ; Open the shared UI directly when WebView2 is present. Otherwise the native
  ; progress page installs the runtime before opening any WebView window.
  ${If} $AawInner = 0
  ${AndIfNot} ${Silent}
    ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
    ${If} $0 == ""
      ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
    ${EndIf}
    ${If} $0 != ""
      Call AawLaunchShell
    ${Else}
      StrCpy $PassiveMode 1
    ${EndIf}
  ${EndIf}
FunctionEnd

; One File instruction compresses the PE once. Each process sets its own output directory.
Function AawExtractDesktop
  File "${MAINBINARYSRCPATH}"
FunctionEnd

Function AawLaunchShell
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  ClearErrors
  Call AawExtractDesktop
  IfErrors shellExtractFailed
  Rename "$PLUGINSDIR\desktop.exe" "$PLUGINSDIR\aaw-installer.exe"
  IfErrors shellExtractFailed
  StrCpy $AawShellArgs ""
  ${If} $UpdateMode = 1
    StrCpy $AawShellArgs "--update"
  ${EndIf}
  ShowWindow $HWNDPARENT ${SW_HIDE}
  ClearErrors
  ExecWait '$\"$PLUGINSDIR\aaw-installer.exe$\" --installer-ui --setup $\"$EXEPATH$\" --destination $\"$INSTDIR$\" $AawShellArgs' $0
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "无法打开安装界面，请重新运行安装包。"
    SetErrorLevel 1
  ${Else}
    ; Older Desktop versions pass /R and rely on setup to restart them. New
    ; handoff helpers omit /R because they own restart and verify its outcome.
    ${If} $0 = 0
      Push $0
      ${GetOptions} $CMDLINE "/R" $1
      ${IfNot} ${Errors}
        Call RunMainBinary
      ${EndIf}
      Pop $0
    ${EndIf}
    SetErrorLevel $0
  ${EndIf}
  Quit
  shellExtractFailed:
    SetErrorLevel 1
    Abort "无法解压安装界面，请检查临时目录后重试。"
FunctionEnd

Function AawReportStage
  ${If} $AawInner = 1
  ${AndIf} $AawProgressPath != ""
    Push $0
    FileOpen $0 "$AawProgressPath" w
    FileWrite $0 "$AawStage"
    FileClose $0
    Pop $0
  ${EndIf}
FunctionEnd

Section WebView2
  StrCpy $AawStage "runtime"
  Call AawReportStage
  ; Check if Webview2 is already installed and skip this section
  ${If} ${RunningX64}
    ReadRegStr $4 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${Else}
    ReadRegStr $4 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $4 == ""
    ReadRegStr $4 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}

  ${If} $4 == ""
    ; Webview2 installation
    ;
    ; Recover a missing runtime for updates as well as first installations.
    ${If} $4 == ""
      !if "${INSTALLWEBVIEW2MODE}" == "downloadBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        DetailPrint "$(webview2Downloading)"
        NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Pop $0
        ${If} $0 == "success"
          DetailPrint "$(webview2DownloadSuccess)"
        ${Else}
          DetailPrint "$(webview2DownloadError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "embedBootstrapper"
        Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebview2Setup.exe"
        Goto install_webview2
      !endif

      !if "${INSTALLWEBVIEW2MODE}" == "offlineInstaller"
        Delete "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        File "/oname=$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe" "${WEBVIEW2INSTALLERPATH}"
        DetailPrint "$(installingWebview2)"
        StrCpy $6 "$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe"
        Goto install_webview2
      !endif

      Goto webview2_done

      install_webview2:
        DetailPrint "$(installingWebview2)"
        ; $6 holds the path to the webview2 installer
        ExecWait "$6 ${WEBVIEW2INSTALLERARGS} /install" $1
        ${If} $1 = 0
          DetailPrint "$(webview2InstallSuccess)"
        ${Else}
          DetailPrint "$(webview2InstallError)"
          Abort "$(webview2AbortError)"
        ${EndIf}
      webview2_done:
    ${EndIf}
  ${Else}
    !if "${MINIMUMWEBVIEW2VERSION}" != ""
      ${VersionCompare} "${MINIMUMWEBVIEW2VERSION}" "$4" $R0
      ${If} $R0 = 1
        update_webview:
          DetailPrint "$(installingWebview2)"
          ${If} ${RunningX64}
            ReadRegStr $R1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate" "path"
          ${Else}
            ReadRegStr $R1 HKLM "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 == ""
            ReadRegStr $R1 HKCU "SOFTWARE\Microsoft\EdgeUpdate" "path"
          ${EndIf}
          ${If} $R1 != ""
            ; Chromium updater docs: https://source.chromium.org/chromium/chromium/src/+/main:docs/updater/user_manual.md
            ; Modified from "HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Microsoft EdgeWebView\ModifyPath"
            ExecWait `"$R1" /install appguid=${WEBVIEW2APPGUID}&needsadmin=true` $1
            ${If} $1 = 0
              DetailPrint "$(webview2InstallSuccess)"
            ${Else}
              MessageBox MB_ICONEXCLAMATION|MB_ABORTRETRYIGNORE "$(webview2InstallError)" IDIGNORE ignore IDRETRY update_webview
              Quit
              ignore:
            ${EndIf}
          ${EndIf}
      ${EndIf}
    !endif
  ${EndIf}
  ${If} $AawInner = 0
  ${AndIfNot} ${Silent}
    Call AawLaunchShell
  ${EndIf}
SectionEnd

; Adapted from Tauri utils.nsh CheckIfAppIsRunning: same Restart Manager
; resource scope and native prompts. Unlike upstream, the silent inner backend
; must ALWAYS ask, and shutdown flags are 0 (never RmForceShutdown).
Function AawCheckRunningApp
  aaw_running_start:
  StrCpy $AawStage "checking-running"
  Call AawReportStage
  !insertmacro RestartManager_StartSession $R0
  ${If} $R0 == ""
    StrCpy $AawStage "probe-error:start:$0"
    Goto aaw_running_error
  ${EndIf}
  !insertmacro RestartManager_RegisterFile $R0 "$INSTDIR\${MAINBINARYNAME}.exe"
  ${If} $0 != 0
    StrCpy $AawStage "probe-error:register:$0"
    Goto aaw_running_end_error
  ${EndIf}
    ; RmGetList input count MUST be zero when the buffer is null.
    StrCpy $1 0
    StrCpy $2 0
    StrCpy $3 0
    System::Call 'RSTRTMGR::RmGetList(p R0, *i .r1, *i r2, p 0, *i .r3) i .r0'
    ${If} $0 = 0
      !insertmacro RestartManager_EndSession $R0
      Push "Native process check passed; target=$INSTDIR\${MAINBINARYNAME}.exe"
      Call AawWriteLog
      Return
    ${ElseIf} $0 != ${ERROR_MORE_DATA}
      StrCpy $AawStage "probe-error:list:$0"
      Goto aaw_running_end_error
    ${EndIf}
    Push "Native process check found running app; target=$INSTDIR\${MAINBINARYNAME}.exe"
    Call AawWriteLog
    StrCpy $AawStage "waiting-close"
    Call AawReportStage
    ; No /SD: this prompt must remain interactive even under /S /AAW-INNER.
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION|MB_SETFOREGROUND "AAW Desktop 正在运行。$\r$\n请保存当前工作。点击确定，由安装程序请求关闭后继续；点击取消停止安装。" IDOK aaw_running_close IDCANCEL aaw_running_cancel
  aaw_running_close:
    Push "User confirmed native Restart Manager shutdown; flags=0 (no force)"
    Call AawWriteLog
    System::Call 'RSTRTMGR::RmShutdown(p R0, i 0, p 0) i .r0'
    Push "Native RmShutdown result=$0"
    Call AawWriteLog
    ${If} $0 = 0
      Goto aaw_running_recheck
    ${EndIf}
    StrCpy $AawStage "close-failed:$0"
    Call AawReportStage
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION|MB_SETFOREGROUND "未能关闭 AAW Desktop。$\r$\n请手动退出客户端，再点击重试；点击取消停止安装。" IDRETRY aaw_running_recheck IDCANCEL aaw_running_cancel
  aaw_running_recheck:
    !insertmacro RestartManager_EndSession $R0
    Goto aaw_running_start
  aaw_running_cancel:
    !insertmacro RestartManager_EndSession $R0
    StrCpy $AawStage "cancelled-running"
    Call AawReportStage
    Push "User cancelled installation while handling running app"
    Call AawWriteLog
    SetErrorLevel 1
    Abort
  aaw_running_end_error:
    !insertmacro RestartManager_EndSession $R0
  aaw_running_error:
    Call AawReportStage
    Push "Native process check failed: $AawStage"
    Call AawWriteLog
    MessageBox MB_OK|MB_ICONSTOP|MB_SETFOREGROUND "无法检查 AAW Desktop 是否正在运行，安装已停止。请查看日志后重试。"
    SetErrorLevel 1
    Abort
FunctionEnd

; 0.1.132 及更早版本退出后会留下 agent-browser 后台进程，占着安装目录里的程序。
; 仅清理 Restart Manager 中创建时间、完整安装路径均匹配的进程。
; 任何一步失败都跳过，安装时后面的占用检查仍会拦住。安装和卸载共用。
!define /IfNDef ERROR_MORE_DATA 234
!macro AawStopSidecar
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $R0
  Push $R1
  Push $6
  Push $7
  Push $8
  Push $9
  Push $R2
  ; Keep the expected file open without write/delete sharing until RM cleanup.
  ; Only accept a fully resolved DOS path. Truncation or aliases fail closed.
  StrLen $6 $INSTDIR
  StrLen $7 "\agent-browser\agent-browser.exe"
  IntOp $6 $6 + $7
  IntOp $6 $6 + 4
  IntCmp $6 ${NSIS_MAX_STRLEN} aawSidecarDone 0 aawSidecarDone
  StrCpy $R2 "$INSTDIR\agent-browser\agent-browser.exe"
  System::Call 'kernel32::CreateFileW(w R2, i 0x80, i 1, p 0, i 3, i 0, p 0) p .r8'
  StrCmp $8 -1 aawSidecarDone
  System::Call 'kernel32::GetFinalPathNameByHandleW(p r8, w .r9, i ${NSIS_MAX_STRLEN}, i 0) i .r0'
  StrCmp $0 0 aawSidecarCloseFile
  IntCmp $0 ${NSIS_MAX_STRLEN} aawSidecarCloseFile 0 aawSidecarCloseFile
  ; The shell can supply an 8.3 installation directory. Expand it before
  ; comparing with the kernel's normalized final path. Reject redirections.
  System::Call 'kernel32::GetLongPathNameW(w R2, w .r7, i ${NSIS_MAX_STRLEN}) i .r0'
  StrCmp $0 0 aawSidecarCloseFile
  IntOp $0 $0 + 4
  IntCmp $0 ${NSIS_MAX_STRLEN} aawSidecarCloseFile 0 aawSidecarCloseFile
  StrCpy $R2 $7
  StrCpy $7 "\\?\$R2"
  System::Call 'kernel32::CompareStringOrdinal(w r9, i -1, w r7, i -1, i 0) i .r0'
  StrCmp $0 2 0 aawSidecarCloseFile
  !insertmacro RestartManager_StartSession $R0
  ${If} $R0 != ""
    !insertmacro RestartManager_RegisterFile $R0 "$INSTDIR\agent-browser\agent-browser.exe"
    ${If} $0 = 0
      StrCpy $1 0
      System::Call 'RSTRTMGR::RmGetList(p R0, *i .r1, *i 0, p 0, *i) i .r0'
      ${If} $0 = ${ERROR_MORE_DATA}
        ; sizeof(RM_PROCESS_INFO) = 668，第一个字段是进程号。
        IntOp $2 $1 * 668
        System::Alloc $2
        Pop $R1
        StrCpy $2 $1
        System::Call 'RSTRTMGR::RmGetList(p R0, *i .r1, *i r2r2, p R1, *i) i .r0'
        ${If} $0 = 0
          StrCpy $3 0
          ${While} $3 < $2
            IntOp $4 $3 * 668
            IntOp $4 $R1 + $4
            System::Call '*$4(i .r5)'
            IntOp $4 $4 + 4
            System::Call '*$4(l .r6)'
            ; SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE
            System::Call 'kernel32::OpenProcess(i 0x101001, i 0, i r5) p .r5'
            ${If} $5 <> 0
              ; RM_UNIQUE_PROCESS is DWORD pid followed by FILETIME creation.
              ; Compare all 64 bits using the same handle as the eventual stop.
              System::Call 'kernel32::GetProcessTimes(p r5, *l .r7, *l, *l, *l) i .r0'
              StrCmp $0 0 aawSidecarCloseProcess
              StrCmp $6 $7 0 aawSidecarCloseProcess
              System::Call 'kernel32::QueryFullProcessImageNameW(p r5, i 0, w .r4, *i ${NSIS_MAX_STRLEN}) i .r0'
              StrCmp $0 0 aawSidecarCloseProcess
              System::Call 'kernel32::GetLongPathNameW(w r4, w .r7, i ${NSIS_MAX_STRLEN}) i .r0'
              StrCmp $0 0 aawSidecarCloseProcess
              IntCmp $0 ${NSIS_MAX_STRLEN} aawSidecarCloseProcess 0 aawSidecarCloseProcess
              System::Call 'kernel32::CompareStringOrdinal(w r7, i -1, w R2, i -1, i 0) i .r0'
              ${If} $0 = 2
                System::Call 'kernel32::TerminateProcess(p r5, i 1)'
                System::Call 'kernel32::WaitForSingleObject(p r5, i 5000)'
              ${EndIf}
              aawSidecarCloseProcess:
              System::Call 'kernel32::CloseHandle(p r5)'
            ${EndIf}
            IntOp $3 $3 + 1
          ${EndWhile}
        ${EndIf}
        System::Free $R1
      ${EndIf}
    ${EndIf}
    !insertmacro RestartManager_EndSession $R0
  ${EndIf}
  aawSidecarCloseFile:
  System::Call 'kernel32::CloseHandle(p r8)'
  aawSidecarDone:
  Pop $R2
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $R1
  Pop $R0
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

Section Install
  StrCpy $AawStage "files"
  Call AawReportStage
  ; 自动递归创建手动输入的不存在安装目录，失败时走统一错误上报。
  StrCpy $AawStage "file-error:mkdir:-:$INSTDIR"
  ClearErrors
  CreateDirectory "$INSTDIR"
  IfErrors aawFileBlocked
  SetOutPath "$INSTDIR"
  IfErrors aawFileBlocked
  StrCpy $AawStage "files"

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  ; Use the native NSIS / Restart Manager interaction for both shell and setup.
  Call AawCheckRunningApp
  StrCpy $AawStage "files"
  Call AawReportStage

  ; Copy main executable
  ; 先清掉旧版本留下的浏览器后台进程，再做占用检查。
  !insertmacro AawStopSidecar
  ; 只打开已有文件，不截断内容。语音资源需要重命名权限，增量包不会改写它们。
  !macro AawCheckFile name access
    IfFileExists "$INSTDIR\${name}" 0 +6
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${name}", i ${access}, i 7, p 0, i 3, i 0, p 0) p.r0 ?e'
    Pop $1
    StrCpy $AawStage "file-error:check:$1:${name}"
    StrCmp $0 -1 aawFileBlocked
    System::Call 'kernel32::CloseHandle(p r0)'
  !macroend
  !insertmacro AawCheckFile "desktop.exe" 0x40000000
  {{#each resources}}
    !if "{{this.[1]}}" == "voice-input\tinyasr\zh.tzf"
      !define AAW_REUSED_ASSET
    !else if "{{this.[1]}}" == "voice-input\tinyasr\silero_vad.onnx"
      !define AAW_REUSED_ASSET
    !endif
    !ifdef AAW_REUSED_ASSET
      !undef AAW_REUSED_ASSET
      !ifndef AAW_DELTA
        !insertmacro AawCheckFile "{{this.[1]}}" 0x10000
      !endif
    !else
      !insertmacro AawCheckFile "{{this.[1]}}" 0x40000000
    !endif
  {{/each}}
  Goto aawFilesAvailable
  aawResourceFailure:
    !ifndef AAW_DELTA
      ; 尚未开始交换模型，没有待恢复的旧文件。
      SetOutPath "$INSTDIR"
      RMDir /r "$R8"
    !endif
  aawFileBlocked:
    Call AawReportStage
    SetErrorLevel 2
    Abort "应用文件正在使用或不可写，请关闭应用后重试。"
  aawFilesAvailable:
  StrCpy $AawStage "file-error:write:-:desktop.exe"
  ClearErrors
  Call AawExtractDesktop
  IfErrors aawFileBlocked

  !ifndef AAW_DELTA
    ; 在目标卷暂存，保留旧版硬链接。
    StrCpy $AawStage "file-error:mkdir:-:voice-input"
    ClearErrors
    GetTempFileName $R8 "$INSTDIR"
    IfErrors aawVoiceAbort
    Delete "$R8"
    CreateDirectory "$R8\voice-input\tinyasr"
    CreateDirectory "$R8\old\tinyasr"
    IfErrors aawVoiceAbort
    !ifdef AAW_USE_COMPONENTS
      StrCpy $AawStage "file-error:unpack:-:components.exe"
      InitPluginsDir
      SetCompress off
      File "/oname=$PLUGINSDIR\components.exe" "${AAW_COMPONENT_CACHE}"
      SetCompress auto
      IfErrors aawVoiceDiscard
      ExecWait '"$PLUGINSDIR\components.exe" /S /D=$R8\voice-input' $0
      IfErrors aawVoiceDiscard
      StrCpy $AawStage "file-error:unpack:$0:components.exe"
      StrCmp $0 0 +1 aawVoiceDiscard
    !endif
    !macro AawStage name
      !if "${name}" == "voice-input\tinyasr\zh.tzf"
        SetOutPath "$R8"
      !else if "${name}" == "voice-input\tinyasr\silero_vad.onnx"
        SetOutPath "$R8"
      !endif
    !macroend
    !macro AawRequireAsset name
      StrCpy $AawStage "file-error:unpack:-:voice-input\${name}"
      IfFileExists "$R8\voice-input\${name}" 0 aawVoiceDiscard
    !macroend
    !macro AawSwap name
      StrCpy $AawStage "file-error:replace:-:voice-input\${name}"
      IfFileExists "$R8\voice-input\${name}" +2 0
      Goto aawVoiceRestore
      IfFileExists "$INSTDIR\voice-input\${name}" 0 +3
      Rename "$INSTDIR\voice-input\${name}" "$R8\old\${name}"
      IfErrors aawVoiceRestore
      Rename "$R8\voice-input\${name}" "$INSTDIR\voice-input\${name}"
      IfErrors aawVoiceRestore
    !macroend
    !macro AawUndo name
      IfFileExists "$R8\voice-input\${name}" +2 0
      Rename "$INSTDIR\voice-input\${name}" "$R8\voice-input\${name}"
      IfFileExists "$R8\old\${name}" 0 +2
      Rename "$R8\old\${name}" "$INSTDIR\voice-input\${name}"
    !macroend
    !macro AawCommit
      !insertmacro AawRequireAsset "tinyasr\zh.tzf"
      !insertmacro AawRequireAsset "tinyasr\silero_vad.onnx"
      ClearErrors
      !insertmacro AawSwap "tinyasr\zh.tzf"
      !insertmacro AawSwap "tinyasr\silero_vad.onnx"
      RMDir /r "$R8"
      Goto aawVoiceDone
      aawVoiceRestore:
      ClearErrors
      !insertmacro AawUndo "tinyasr\silero_vad.onnx"
      !insertmacro AawUndo "tinyasr\zh.tzf"
      ; 回滚也失败时必须保留旧文件。
      IfErrors aawVoiceAbort
      aawVoiceDiscard:
      RMDir /r "$R8"
      aawVoiceAbort:
      Call AawReportStage
      SetErrorLevel 2
      Abort "语音资源未能完成替换，请关闭应用后重试。"
      aawVoiceDone:
      ; 新组合已就位。只回收旧安装器清单里的文件，不跟随目录联接，不强制解锁。
      System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\voice-input") i.r0'
      IntOp $0 $0 & 0x400
      IntCmp $0 0 0 aawRetired aawRetired
      Delete "$INSTDIR\voice-input\onnxruntime.dll"
      Delete "$INSTDIR\voice-input\sherpa-onnx-c-api.dll"
      System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\voice-input\senseready") i.r0'
      IntOp $0 $0 & 0x400
      IntCmp $0 0 0 aawRetired aawRetired
      Delete "$INSTDIR\voice-input\senseready\model.int8.onnx"
      Delete "$INSTDIR\voice-input\senseready\tokens.txt"
      RMDir "$INSTDIR\voice-input\senseready"
      aawRetired:
      ClearErrors
    !macroend
  !endif
  ; Copy resources
  {{#each resources_dirs}}
    StrCpy $AawStage "file-error:mkdir:-:{{this}}"
    ClearErrors
    CreateDirectory "$INSTDIR\\{{this}}"
    IfErrors aawResourceFailure
  {{/each}}
  {{#each resources}}
    StrCpy $AawStage "file-error:write:-:{{this.[1]}}"
    ClearErrors
    !ifdef AAW_USE_COMPONENTS
      !define AAW_CACHED_FILE
      !if "{{this.[1]}}" == "voice-input\aaw-voice.exe"
        CopyFiles /SILENT /FILESONLY "$R8\voice-input\aaw-voice.exe" "$INSTDIR\voice-input"
      !else if "{{this.[1]}}" == "workflow-engine\workflow_service.exe"
        CopyFiles /SILENT /FILESONLY "$R8\voice-input\workflow_service.exe" "$INSTDIR\workflow-engine"
      !else if "{{this.[1]}}" == "workflow-engine\question-tracker.exe"
        CopyFiles /SILENT /FILESONLY "$R8\voice-input\question-tracker.exe" "$INSTDIR\workflow-engine"
      !else if "{{this.[1]}}" == "presentation\aaw-slides.exe"
        CopyFiles /SILENT /FILESONLY "$R8\voice-input\aaw-slides.exe" "$INSTDIR\presentation"
      !else
        !insertmacro AawStage "{{this.[1]}}"
        !if "{{this.[1]}}" != "voice-input\tinyasr\zh.tzf"
        !if "{{this.[1]}}" != "voice-input\tinyasr\silero_vad.onnx"
          !undef AAW_CACHED_FILE
        !endif
        !endif
      !endif
    !else
      !ifndef AAW_DELTA
        !insertmacro AawStage "{{this.[1]}}"
      !endif
    !endif
    IfErrors aawResourceFailure
    !ifdef AAW_CACHED_FILE
      !undef AAW_CACHED_FILE
    !else
      File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
      IfErrors aawResourceFailure
    !endif
    SetOutPath "$INSTDIR"
    IfErrors aawResourceFailure
  {{/each}}
  !ifndef AAW_DELTA
    !insertmacro AawCommit
  !endif

  ; Copy external binaries
  ; 命令行 aaw 放在单独的 bin 里，加进用户 PATH 后不会带出主程序和卸载程序。
  ; 覆盖安装时它可能正被脚本使用，写不进去就沿用旧的，不让整个安装失败。
  CreateDirectory "$INSTDIR\bin"
  SetOverwrite try
  {{#each binaries}}
    File /a "/oname=bin\\{{this}}" "{{no-escape @key}}"
  {{/each}}
  SetOverwrite on
  nsExec::Exec '"$INSTDIR\bin\aaw.exe" path add'
  Pop $0
  ${If} $0 != 0
    Push "aaw was not added to PATH: $0"
    Call AawWriteLog
  ${EndIf}

  ; Create file associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$INSTDIR\${MAINBINARYNAME}.exe,0" "Open with ${PRODUCTNAME}" "$INSTDIR\${MAINBINARYNAME}.exe $\"%1$\""
    {{/each}}
  {{/each}}

  ; Register deep links
  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  ; Register the classic File Explorer menu for a single folder.
  WriteRegStr HKCU "${AAW_EXPLORER_VERB}" "" "在 AAW 中打开"
  WriteRegStr HKCU "${AAW_EXPLORER_VERB}" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr HKCU "${AAW_EXPLORER_VERB}" "MultiSelectModel" "Single"
  WriteRegStr HKCU "${AAW_EXPLORER_VERB}\command" "" "${AAW_EXPLORER_COMMAND}"

  ; Create uninstaller
  StrCpy $AawStage "register"
  Call AawReportStage
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Save $INSTDIR in registry for future installations
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  !if "${INSTALLMODE}" == "both"
    ; Save install mode to be selected by default for the next installation such as updating
    ; or when uninstalling
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ; Remove old main binary if it doesn't match new main binary name
  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  ; Save current MAINBINARYNAME for future updates
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; Registry information for add/remove programs
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $0 $1 $2
  IntOp $0 $0 + ${ESTIMATEDSIZE}
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$0"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  StrCpy $AawStage "shortcuts"
  Call AawReportStage
  ; Create start menu shortcut
  !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
    Call CreateOrUpdateStartMenuShortcut
  !insertmacro MUI_STARTMENU_WRITE_END

  ; Create desktop shortcut for silent and passive installers
  ; because finish page will be skipped
  ${If} $AawDesktopShortcut = 1
    Call CreateOrUpdateDesktopShortcut
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif

  ; Auto close this page for passive mode
  ${If} $PassiveMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function .onInstSuccess
  StrCpy $AawStage "complete"
  Call AawReportStage
  StrCpy $AawInstalling 0
  Push "AAW Desktop ${VERSION} installed successfully."
  Call AawWriteLog
  ; Check for `/R` flag only in silent and passive installers because
  ; GUI installer has a toggle for the user to (re)start the app
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $R0
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$R0"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
  !endif

  !insertmacro MUI_UNGETLANGUAGE

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
FunctionEnd

Section Uninstall

  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  !insertmacro AawStopSidecar

  ; Leave the menu registered if a newer installer has claimed it at a different path.
  ReadRegStr $R7 HKCU "${AAW_EXPLORER_VERB}\command" ""
  ${If} $R7 == "${AAW_EXPLORER_COMMAND}"
    DeleteRegKey HKCU "${AAW_EXPLORER_VERB}"
  ${EndIf}

  ; Delete the app directory and its content from disk
  ; Copy main executable
  Delete "$INSTDIR\${MAINBINARYNAME}.exe"

  ; Delete resources
  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}

  ; 移出 PATH 要用 aaw 自己，所以先运行再删除。
  ${If} $UpdateMode <> 1
    nsExec::Exec '"$INSTDIR\bin\aaw.exe" path remove'
    Pop $0
  ${EndIf}
  {{#each binaries}}
    Delete "$INSTDIR\bin\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR\bin"

  ; Delete app associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}

  ; Delete deep links
  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $R7 SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}

  ; 通知链接 aaw:// 由应用启动时注册（notification_links.rs），仍指向本程序时一并删除
  ReadRegStr $R7 HKCU "Software\Classes\aaw\shell\open\command" ""
  ${If} $R7 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
    DeleteRegKey HKCU "Software\Classes\aaw"
  ${EndIf}


  ; Delete uninstaller
  Delete "$INSTDIR\uninstall.exe"

  {{#each resources_ancestors}}
  RMDir /REBOOTOK "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"

  ; Remove shortcuts if not updating
  ${If} $UpdateMode <> 1
    !insertmacro DeleteAppUserModelId

    ; Remove start menu shortcut
    !insertmacro MUI_STARTMENU_GETFOLDER Application $AppStartMenuFolder
    !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    ; Remove desktop shortcuts
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ; Remove registry information for add/remove programs
  !if "${INSTALLMODE}" == "both"
    DeleteRegKey SHCTX "${UNINSTKEY}"
  !else if "${INSTALLMODE}" == "perMachine"
    DeleteRegKey HKLM "${UNINSTKEY}"
  !else
    DeleteRegKey HKCU "${UNINSTKEY}"
  !endif

  ; Removes the Autostart entry for ${PRODUCTNAME} from the HKCU Run key if it exists.
  ; This ensures the program does not launch automatically after uninstallation if it exists.
  ; If it doesn't exist, it does nothing.
  ; We do this when not updating (to preserve the registry value on updates)
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}

  ; Delete app data if the checkbox is selected
  ; and if not updating
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ; Clear the install location $INSTDIR from registry
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    ; Clear the install language from registry
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"

    SetShellVarContext current
    RmDir /r "$APPDATA\${BUNDLEID}"
    RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  ; Auto close if passive mode or updating
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

Function RestorePreviousInstallLocation
  ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $4 "" +2 0
    StrCpy $INSTDIR $4
FunctionEnd

Function Skip
  Abort
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd
Function un.SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd

Function CreateOrUpdateStartMenuShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  StrCpy $R0 0

  !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R0 1
  ${EndIf}

  ${If} $R0 = 1
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  !if "${STARTMENUFOLDER}" != ""
    CreateDirectory "$SMPROGRAMS\$AppStartMenuFolder"
    CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
  !else
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !endif
FunctionEnd

Function CreateOrUpdateDesktopShortcut
  ; We used to use product name as MAINBINARYNAME
  ; migrate old shortcuts to target the new MAINBINARYNAME
  !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\$OldMainBinaryName"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Return
  ${EndIf}

  ; Skip creating shortcut if in update mode or no shortcut mode
  ; but always create if migrating from wix
  ${If} $WixMode = 0
    ${If} $UpdateMode = 1
    ${OrIf} $NoShortcutMode = 1
      Return
    ${EndIf}
  ${EndIf}

  CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
FunctionEnd
