!macro customInstall
  DetailPrint "Installing rclone..."
  ${If} ${UAC_IsInnerInstance}
    !insertmacro UAC_AsUser_Call Label installRclone ${UAC_SYNCINSTDIR}|${UAC_SYNCREGISTERS}
  ${Else}
    Call :installRclone
  ${EndIf}
  ${If} $0 != 0
    DetailPrint "LudyRudy will retry the rclone download on first launch."
  ${EndIf}
  Goto installRcloneDone
  installRclone:
    ClearErrors
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --install-rclone' $0
    ${If} ${Errors}
      StrCpy $0 1
      ClearErrors
    ${EndIf}
    Return
  installRcloneDone:
!macroend
