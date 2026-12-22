; Custom steps for the electron-builder NSIS installer (picked up from directories.buildResources).

!include nsDialogs.nsh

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
  Var DesktopShortcutCheckbox
  Var DesktopShortcutState ; stays empty when the page is never shown (silent install, auto-update)

  !macro customPageAfterChangeDir
    Page custom shortcutPageShow shortcutPageLeave

    Function shortcutPageShow
      ${If} ${isUpdated}
        Abort
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "Shortcuts" "Choose which shortcuts to create."
      nsDialogs::Create 1018
      Pop $0
      ${NSD_CreateCheckbox} 0 0 100% 12u "Create a desktop shortcut"
      Pop $DesktopShortcutCheckbox
      ${If} $DesktopShortcutState != ${BST_UNCHECKED}
        ${NSD_Check} $DesktopShortcutCheckbox
      ${EndIf}
      nsDialogs::Show
    FunctionEnd

    Function shortcutPageLeave
      ${NSD_GetState} $DesktopShortcutCheckbox $DesktopShortcutState
    FunctionEnd
  !macroend

  ; Runs after electron-builder has created its shortcuts, so only the user's choice is applied here.
  !macro customInstall
    ${If} $DesktopShortcutState == ${BST_UNCHECKED}
      WinShell::UninstShortcut "$newDesktopLink"
      Delete "$newDesktopLink"
    ${ElseIf} $DesktopShortcutState == ${BST_CHECKED}
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    ${EndIf}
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
