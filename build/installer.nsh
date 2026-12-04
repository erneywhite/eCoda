; Custom NSIS hooks, picked up by electron-builder from build/installer.nsh.
;
; Silent installs (the auto-update runs the installer with /S) keep the
; installer window hidden, so no empty frame flashes on screen during the
; update. Manual (non-silent) installs are not affected.
;
; shortcut: precautionary — owner of the black window not identified yet; revisit after the poll during the 1.10.0 update

!include LogicLib.nsh
!include WinMessages.nsh

!macro customInit
  ${If} ${Silent}
    HideWindow
    ShowWindow $HWNDPARENT ${SW_HIDE}
  ${EndIf}
!macroend
