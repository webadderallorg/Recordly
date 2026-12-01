!macro customInit
  !ifndef BUILD_UNINSTALLER
    # Earlier Recordly updaters pass --updated without the /S switch.
    ${if} ${isUpdated}
      SetSilent silent
    ${endif}
  !endif
!macroend
