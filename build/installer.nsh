!ifndef BUILD_UNINSTALLER
!ifdef APP_64
Var recordlyUpdateNonce
Var recordlyUpdateParent
Var recordlyUpdateStage
Var recordlyUpdateBackup
Var recordlyUpdateSignal
Var recordlyUpdateProcess

!macro customHeader
  VIAddVersionKey /LANG=1033 "RecordlyUpdateProtocol" "RecordlyStagedUpdate-3a187918d4f640939a87aa5bf14fe2da"

Function RecordlyStageUpdate
  SetSilent silent

  # Validate the nonce before using it to name any file or directory.
  StrLen $0 $recordlyUpdateNonce
  System::Call 'shlwapi::StrSpnW(w "$recordlyUpdateNonce", w "0123456789abcdef") i.r1'
  ${If} $0 != 32
  ${OrIf} $1 != 32
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${StdUtils.GetParameter} $recordlyUpdateParent "recordly-parent" "0"
  ${StdUtils.GetParameter} $R6 "recordly-install-dir" ""
  ReadRegStr $R7 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $R8 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R6 == ""
    SetErrorLevel 2
    Quit
  ${ElseIf} $R6 == $R7
    # Machine-wide staging must inherit the security of Program Files. Never
    # consume prepared files from a user-writable cache in an elevated process.
    ${GetParent} "$R7" $R9
    ${If} $R9 != "$PROGRAMFILES64"
      SetErrorLevel 81
      Quit
    ${EndIf}
    ${IfNot} ${UAC_IsAdmin}
      !insertmacro UAC_RunElevated
      ${If} $0 == 0
      ${AndIf} $1 == 1
        SetErrorLevel $2
      ${Else}
        SetErrorLevel $0
      ${EndIf}
      Quit
    ${EndIf}
    SetShellVarContext all
  ${ElseIf} $R6 == $R8
    SetShellVarContext current
  ${Else}
    SetErrorLevel 81
    Quit
  ${EndIf}

  StrCpy $INSTDIR $R6
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r0'
  IntOp $1 $0 & 0x400
  ${If} $0 == -1
  ${OrIf} $1 != 0
  ${OrIfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    SetErrorLevel 81
    Quit
  ${EndIf}

  System::Call 'kernel32::OpenProcess(i 0x100000, i 0, i $recordlyUpdateParent) p.s'
  Pop $recordlyUpdateProcess
  ${If} $recordlyUpdateProcess == 0
    SetErrorLevel 2
    Quit
  ${EndIf}
  StrCpy $recordlyUpdateStage "$INSTDIR.recordly-next-$recordlyUpdateNonce"
  StrCpy $recordlyUpdateBackup "$INSTDIR.recordly-previous-$recordlyUpdateNonce"
  StrCpy $recordlyUpdateSignal "$EXEDIR\recordly-update-$recordlyUpdateNonce"
  System::Call 'kernel32::GetFileAttributesW(w "$recordlyUpdateStage") i.r0'
  ${If} $0 != -1
    SetErrorLevel 2
    Quit
  ${EndIf}

  InitPluginsDir
  ClearErrors
  CreateDirectory "$recordlyUpdateStage"
  IfErrors recordlyStageFailed
  SetOutPath "$recordlyUpdateStage"
  !ifdef COMPRESS
    SetCompress off
  !endif
  File /oname=$PLUGINSDIR\app-64.${COMPRESSION_METHOD} "${APP_64}"
  !ifdef COMPRESS
    SetCompress "${COMPRESS}"
  !endif
  ClearErrors
  Nsis7z::Extract "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}"
  IfErrors recordlyStageFailed
  File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"
  IfErrors recordlyStageFailed
  IfFileExists "$recordlyUpdateStage\${APP_EXECUTABLE_FILENAME}" 0 recordlyStageFailed
  IfFileExists "$recordlyUpdateStage\resources\app.asar" 0 recordlyStageFailed

  SetOutPath "$TEMP"
  IfFileExists "$recordlyUpdateSignal.cancel" recordlyStageFailed
  ClearErrors
  FileOpen $0 "$recordlyUpdateStage\.recordly-ready" w
  IfErrors recordlyStageFailed
  FileClose $0

  # The app authorizes activation after rechecking its restart guard. The
  # installer itself waits for the original process to release its files.
  recordlyWaitForActivation:
    IfFileExists "$recordlyUpdateSignal.cancel" recordlyStageFailed
    IfFileExists "$recordlyUpdateSignal.activate" recordlyWaitForExit
    System::Call 'kernel32::WaitForSingleObject(p $recordlyUpdateProcess, i 250) i.r0'
    StrCmp $0 258 recordlyWaitForActivation
    IfFileExists "$recordlyUpdateSignal.cancel" recordlyStageFailed
    IfFileExists "$recordlyUpdateSignal.activate" recordlyWaitForExit recordlyStageFailed

  recordlyWaitForExit:
    System::Call 'kernel32::WaitForSingleObject(p $recordlyUpdateProcess, i 15000) i.r0'
    StrCmp $0 0 0 recordlyStageFailed
    System::Call 'kernel32::CloseHandle(p $recordlyUpdateProcess)'
    Delete "$recordlyUpdateStage\.recordly-ready"

    StrCpy $2 0
  recordlyMoveOld:
    ClearErrors
    Rename "$INSTDIR" "$recordlyUpdateBackup"
    IfErrors 0 recordlyActivate
    IntOp $2 $2 + 1
    IntCmp $2 32 recordlyReopenOld 0 recordlyReopenOld
    Sleep 250
    Goto recordlyMoveOld

  recordlyActivate:
    ClearErrors
    Rename "$recordlyUpdateStage" "$INSTDIR"
    IfErrors recordlyRollBack
    WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" DisplayVersion "${VERSION}"
    !ifdef ESTIMATED_SIZE
      WriteRegDWORD SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" EstimatedSize ${ESTIMATED_SIZE}
    !endif
    ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" "--updated"
    SetShellVarContext current
    ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $0
    CreateDirectory "$0"
    System::Call 'kernel32::CopyFileW(w "$EXEPATH", w "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}", i 0)i'
    RMDir /r "$recordlyUpdateBackup"
    !insertmacro quitSuccess

  recordlyRollBack:
    ClearErrors
    Rename "$recordlyUpdateBackup" "$INSTDIR"
    IfErrors recordlyStageFailed

  recordlyReopenOld:
    ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" ""

  recordlyStageFailed:
    SetOutPath "$TEMP"
    RMDir /r "$recordlyUpdateStage"
    SetErrorLevel 2
    Quit
FunctionEnd
!macroend
!endif
!endif

!macro customInit
  !ifndef BUILD_UNINSTALLER
    !ifdef APP_64
      ${StdUtils.GetParameter} $recordlyUpdateNonce "recordly-stage" ""
      ${If} $recordlyUpdateNonce != ""
        Call RecordlyStageUpdate
      ${EndIf}
    !endif

    # Earlier Recordly updaters pass --updated without the /S switch.
    ${if} ${isUpdated}
      SetSilent silent
    ${endif}
  !endif
!macroend
