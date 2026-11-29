; Additions to electron-builder's NSIS installer (nsis.include in scripts/dist.ts).
;
; electron-builder always keeps a copy of the installer in %LOCALAPPDATA%\fledge-updater for
; its auto-updater, and its uninstaller leaves that copy behind. Fledge has no auto-update, so
; the copy is removed right after installing, and again on uninstall for older installs.

!macro fledgeRemoveInstallerCopy
  !ifdef APP_INSTALLER_STORE_FILE
    Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  !endif
  ; Only removed when empty.
  RMDir "$LOCALAPPDATA\fledge-updater"
!macroend

!macro customInstall
  !insertmacro fledgeRemoveInstallerCopy
!macroend

!macro customUnInstall
  !insertmacro fledgeRemoveInstallerCopy
!macroend
