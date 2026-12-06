; Fjordwatch installer for Windows (NSIS).
; Built by build/make-win-installer.js. The uninstaller is written during
; installation (WriteUninstaller), so building needs no Windows or Wine.
; Copyright (c) 2026 Jonas Olsen-Sund (LastJaegerVA). MIT licence.

Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 64

!ifndef VERSION
  !error "VERSION not defined"
!endif
!ifndef SRC
  !error "SRC (folder with the unpacked app) not defined"
!endif
!ifndef OUTFILE
  !define OUTFILE "Fjordwatch-Setup-${VERSION}.exe"
!endif

!define APPNAME "Fjordwatch"
!define EXE "Fjordwatch.exe"
!define PUBLISHER "LastJaegerVA"
!define AUMID "io.github.lastjaegerva.fjordwatch"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${AUMID}"
!define UNINSTALLER "Uninstall Fjordwatch.exe"

Name "${APPNAME}"
OutFile "${OUTFILE}"
; Per-user install: no administrator rights needed (like Discord or VS Code
; user installs). Fjordwatch asks for admin itself only for tasks that need it.
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
BrandingText "${APPNAME} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "${APPNAME}"
VIAddVersionKey /LANG=1033 "FileDescription" "${APPNAME} Setup"
VIAddVersionKey /LANG=1033 "CompanyName" "${PUBLISHER}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Copyright (c) 2026 Jonas Olsen-Sund (LastJaegerVA)"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_ABORTWARNING
!define MUI_LANGDLL_ALLLANGUAGES

; Pages
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "${SRC}\LICENSE.txt"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

; Languages: picked automatically from the Windows display language.
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Norwegian"

LangString CloseApp ${LANG_ENGLISH} "Fjordwatch is running. It will be closed so it can be updated."
LangString CloseApp ${LANG_NORWEGIAN} "Fjordwatch kjører. Det lukkes så det kan oppdateres."
LangString DesktopLink ${LANG_ENGLISH} "Desktop shortcut"
LangString DesktopLink ${LANG_NORWEGIAN} "Snarvei på skrivebordet"
LangString KeepData ${LANG_ENGLISH} "Your Fjordwatch settings and history are kept in %APPDATA%\Fjordwatch. Delete that folder too?"
LangString KeepData ${LANG_NORWEGIAN} "Innstillingene og historikken til Fjordwatch ligger i %APPDATA%\Fjordwatch. Vil du slette den mappen også?"

!macro CloseRunning
  nsProcess::_FindProcess "${EXE}"
  Pop $R0
  ${If} $R0 == 0
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONINFORMATION "$(CloseApp)"
    ${EndIf}
    nsProcess::_KillProcess "${EXE}"
    Pop $R0
    Sleep 1500
  ${EndIf}
  nsProcess::_Unload
!macroend

Function .onInit
  !insertmacro CloseRunning
FunctionEnd

Section "Fjordwatch" SecMain
  SectionIn RO
  SetShellVarContext current
  ; Remove the previous version's app files (user data lives elsewhere).
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  SetOutPath "$INSTDIR"
  File /r "${SRC}\*.*"
  WriteUninstaller "$INSTDIR\${UNINSTALLER}"

  ; Start menu shortcut with the app's AppUserModelID, so Windows shows
  ; Fjordwatch's notifications.
  CreateShortCut "$SMPROGRAMS\${APPNAME}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0
  WinShell::SetLnkAUMI "$SMPROGRAMS\${APPNAME}.lnk" "${AUMID}"
  ${IfNot} ${Silent}
    CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0
    WinShell::SetLnkAUMI "$DESKTOP\${APPNAME}.lnk" "${AUMID}"
  ${EndIf}

  ; "Installed apps" entry.
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${EXE},0"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "${UNINST_KEY}" "URLInfoAbout" "https://github.com/LastJaegerVA/fjordwatch"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\${UNINSTALLER}"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\${UNINSTALLER}" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" $0
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

; Silent updates (Fjordwatch's self-update runs the installer with /S
; --force-run): start the app again afterwards.
Function .onInstSuccess
  ${If} ${Silent}
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "--force-run" $R1
    ${IfNot} ${Errors}
      Exec '"$INSTDIR\${EXE}"'
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro CloseRunning
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\${APPNAME}.lnk"
  Delete "$DESKTOP\${APPNAME}.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINST_KEY}"
  ; Remove the "start with Windows" entry if the user turned it on.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${AUMID}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APPNAME}"
  ${IfNot} ${Silent}
    MessageBox MB_YESNO|MB_ICONQUESTION "$(KeepData)" /SD IDNO IDNO keep
      RMDir /r "$APPDATA\${APPNAME}"
    keep:
  ${EndIf}
SectionEnd
