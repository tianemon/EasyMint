; Generated shortcut paths and the old uninstall/keep checks belong to the
; upstream installer. Only opt in for the same installation directory.
!define EASYMINT_KEEP_SAME_DIR_LINKS

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    !include "Win\COM.nsh"
    Function EasyMintUpdateLinkIcon
      Exch $0 ; installer-owned shortcut path
      Push $1
      Push $2
      Push $3
      Push $4
      Push $5
      IfFileExists "$0" 0 done
      !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r1 ""
      StrCmp $1 0 done
      ${IUnknown::QueryInterface} $1 '("${IID_IPersistFile}",.r2)'
      StrCmp $2 0 releaseLink
      ${IPersistFile::Load} $2 '(r0,2).r3'
      StrCmp $3 0 0 releaseFile
      ${IShellLink::GetPath} $1 '(.r4,${NSIS_MAX_STRLEN},0,0).r3'
      StrCmp $3 0 0 releaseFile
      StrCmp $4 "$appExe" 0 releaseFile
      ${IShellLink::GetIconLocation} $1 '(.r4,${NSIS_MAX_STRLEN},.r5).r3'
      StrCmp $3 0 0 releaseFile
      StrCmp $5 0 0 releaseFile
      ; Empty, the embedded EXE icon and the previous M default are installer-owned choices.
      ; Retain any explicitly selected dark/legacy or custom icon.
      StrCmp $4 "" update
      StrCmp $4 "$appExe" update
      StrCmp $4 "$INSTDIR\resources\EasyMint-icon-v2.ico" 0 releaseFile
      update:
      ${IShellLink::SetIconLocation} $1 '("$INSTDIR\resources\EasyMint-icon-v3.ico",0).r3'
      StrCmp $3 0 0 releaseFile
      ${IPersistFile::Save} $2 '(r0,1).r3'
      StrCmp $3 0 0 releaseFile
      System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x0005, w r0, p 0)'
      releaseFile:
      ${IUnknown::Release} $2 ""
      releaseLink:
      ${IUnknown::Release} $1 ""
      done:
      Pop $5
      Pop $4
      Pop $3
      Pop $2
      Pop $1
      Pop $0
    FunctionEnd
  !endif
!macroend

!macro customInstall
  ${if} ${FileExists} "$INSTDIR\resources\EasyMint-icon-v3.ico"
    Push "$newStartMenuLink"
    Call EasyMintUpdateLinkIcon
    Push "$newDesktopLink"
    Call EasyMintUpdateLinkIcon
    ; SHCNE_UPDATEITEM, SHCNF_PATHW. Refresh just the installed EXE and ICO;
    ; no Explorer restart, icon-cache deletion or changes to taskbar pins.
    System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x0005, w "$INSTDIR\resources\EasyMint-icon-v3.ico", p 0)'
    System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x0005, w "$appExe", p 0)'
  ${endif}
!macroend

!macro customUnInstall
  ; 仅清理更新缓存，不删用户数据（~/.easymint）
  RMDir /r "$LOCALAPPDATA\easymint-updater"
!macroend
