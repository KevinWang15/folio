; Folio's additions to the Windows installer electron-builder makes (package.json "build.nsis").
; The app is the native part, folio.exe (tray, search box): the Start menu entry starts it, and it
; starts the window ("Folio Window.exe") when it's needed. The entry carries the app's
; AppUserModelID, so the window's taskbar button is that entry's and a pin starts the native part.

!macro customInstall
  CreateShortCut "$SMPROGRAMS\Folio.lnk" "$INSTDIR\folio.exe" "" "$INSTDIR\folio.exe" 0
  ClearErrors
  WinShell::SetLnkAUMI "$SMPROGRAMS\Folio.lnk" "${APP_ID}"
  ; Started at once, as a person who just installed it expects (and after an update, again).
  Exec '"$INSTDIR\folio.exe"'
!macroend

; Before installing over it or removing it: the native part quits itself and its window when asked;
; whatever is left is ended, so no file is in use.
!macro customCheckAppRunning
  ${if} ${FileExists} "$INSTDIR\folio.exe"
    nsExec::Exec '"$INSTDIR\folio.exe" quit'
    Pop $0
    Sleep 1500
  ${endIf}
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM folio.exe'
  Pop $0
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}"'
  Pop $0
  Sleep 300
!macroend

; The shortcut goes with every uninstall (an update makes it again). Removed for good only: what the
; native part registers for this user (start at login, folio: links, the notifications' name and
; icon). Its settings and sign-in (%APPDATA%\Folio) stay, as the window's profile does.
!macro customUnInstall
  WinShell::UninstShortcut "$SMPROGRAMS\Folio.lnk"
  Delete "$SMPROGRAMS\Folio.lnk"
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Folio"
    DeleteRegKey HKCU "Software\Classes\folio"
    DeleteRegKey HKCU "Software\Classes\AppUserModelId\${APP_ID}"
  ${endIf}
!macroend
