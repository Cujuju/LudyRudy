!macro customInstall
  CopyFiles /SILENT "$EXEPATH" "$INSTDIR\update-seed.bin"
!macroend

!macro customUnInstall
  Delete "$INSTDIR\update-seed.bin"
!macroend
