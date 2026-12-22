; Custom steps for the electron-builder NSIS installer (picked up from directories.buildResources).

; electron-builder always puts the header image on the right; drop that so it sits on the left.
!ifdef MUI_HEADERIMAGE_RIGHT
  !undef MUI_HEADERIMAGE_RIGHT
!endif

; The header image control (1046) is much wider than the logo drawn in it, which leaves the title
; (1037) and subtitle (1038) near the middle. Shrink the control to 2/5 (the 60x57 shape of
; installerHeader.bmp, which is fitted into it) and start the text there.
!macro alignHeaderText
  System::Call "*(i 0, i 0, i 0, i 0) p.r1"
  GetDlgItem $0 $HWNDPARENT 1046
  System::Call "user32::GetWindowRect(p r0, p r1)"
  System::Call "user32::MapWindowPoints(p 0, p $HWNDPARENT, p r1, i 2)"
  System::Call "*$1(i .r2, i .r3, i .r4, i .r5)"
  IntOp $4 $4 - $2
  IntOp $4 $4 * 2
  IntOp $4 $4 / 5
  IntOp $5 $5 - $3
  System::Call "user32::SetWindowPos(p r0, p 0, i r2, i r3, i r4, i r5, i 0x14)"
  IntOp $8 $2 + $4 ; left edge for the text

  !insertmacro moveHeaderControl 1037
  !insertmacro moveHeaderControl 1038
  System::Free $1
!macroend

!macro moveHeaderControl ID
  GetDlgItem $0 $HWNDPARENT ${ID}
  System::Call "user32::GetWindowRect(p r0, p r1)"
  System::Call "user32::MapWindowPoints(p 0, p $HWNDPARENT, p r1, i 2)"
  System::Call "*$1(i .r2, i .r3, i .r4, i .r5)"
  IntOp $4 $4 - $8
  IntOp $5 $5 - $3
  System::Call "user32::SetWindowPos(p r0, p 0, i r8, i r3, i r4, i r5, i 0x14)"
!macroend

!ifndef BUILD_UNINSTALLER
  !define MUI_CUSTOMFUNCTION_GUIINIT alignHeader
  Function alignHeader
    !insertmacro alignHeaderText
  FunctionEnd
!else
  !define MUI_CUSTOMFUNCTION_UNGUIINIT un.alignHeader
  Function un.alignHeader
    !insertmacro alignHeaderText
  FunctionEnd
!endif

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Welcome to ${PRODUCT_NAME}"
  !define MUI_WELCOMEPAGE_TEXT "Sync, translate, extract and generate subtitles for your videos.$\r$\n$\r$\nClick Next to continue."
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_WELCOME
!macroend

!ifndef BUILD_UNINSTALLER
  ; The finish page decides the desktop shortcut, so drop the one electron-builder just created.
  ; Silent installs and auto-updates have no checkbox and keep the default behaviour.
  !macro customInstall
    ${IfNot} ${Silent}
    ${AndIfNot} ${isUpdated}
      WinShell::UninstShortcut "$newDesktopLink"
      Delete "$newDesktopLink"
    ${EndIf}
  !macroend

  ; Replaces electron-builder's finish page, so "Run app" (StartApp) is repeated from its template.
  ; MUI's "show readme" checkbox is reused as the shortcut checkbox.
  !macro customFinishPage
    Function StartApp
      ${if} ${isUpdated}
        StrCpy $1 "--updated"
      ${else}
        StrCpy $1 ""
      ${endif}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd

    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
    !define MUI_FINISHPAGE_SHOWREADME
    !define MUI_FINISHPAGE_SHOWREADME_TEXT "Create a desktop shortcut"
    !define MUI_FINISHPAGE_SHOWREADME_FUNCTION createDesktopLink
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW finishPageShow
    !insertmacro MUI_PAGE_FINISH

    Function createDesktopLink
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    FunctionEnd

    ; An update must not bring back a shortcut the user removed.
    Function finishPageShow
      ${If} ${isUpdated}
        ${NSD_Uncheck} $mui.FinishPage.ShowReadme
        ShowWindow $mui.FinishPage.ShowReadme ${SW_HIDE}
      ${EndIf}
    FunctionEnd
  !macroend
!endif

; Never deletes during an auto-update or a silent uninstall (/SD IDNO).
!macro customUnInstall
  ${IfNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your settings, saved API key, translation cache and downloaded Whisper models?" /SD IDNO IDNO keepAppData
    ${If} $installMode == "all"
      SetShellVarContext current ; Electron data is always per user
    ${EndIf}
    RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
    keepAppData:
  ${EndIf}
!macroend
