; Added to the setup file that electron-builder makes. Everything is for the current user only.

!macro menuItem ROOT KEY LABEL ARGS
  WriteRegStr HKCU "${ROOT}\shell\${KEY}" "MUIVerb" "${LABEL}"
  WriteRegStr HKCU "${ROOT}\shell\${KEY}\command" "" '"$INSTDIR\Dotori.exe" ${ARGS}"%1"'
!macroend

!macro addMenu EXT
  !define ROOT "Software\Classes\SystemFileAssociations\${EXT}\shell\Dotori"
  WriteRegStr HKCU "${ROOT}" "MUIVerb" "도토리"
  WriteRegStr HKCU "${ROOT}" "Icon" "$INSTDIR\Dotori.exe,0"
  WriteRegStr HKCU "${ROOT}" "SubCommands" ""
  !insertmacro menuItem "${ROOT}" "1open" "열기" ""
  !insertmacro menuItem "${ROOT}" "2here" "여기에 풀기" "--extract-here "
  !insertmacro menuItem "${ROOT}" "3folder" "새 폴더에 풀기" "--extract-folder "
  !undef ROOT
!macroend

; Removes a key that other programs use too, but only when nothing is left in it. "/ifempty" alone looks at the keys below
; it and not at its values. The value without a name is listed as empty, so it is asked for by itself.
!macro dropIfEmpty KEY
  ReadRegStr $0 HKCU "${KEY}" ""
  EnumRegValue $1 HKCU "${KEY}" 0
  EnumRegValue $2 HKCU "${KEY}" 1
  ${if} "$0$1$2" == ""
    DeleteRegKey /ifempty HKCU "${KEY}"
  ${endif}
!macroend

!macro removeMenu EXT
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\${EXT}\shell\Dotori"
  !insertmacro dropIfEmpty "Software\Classes\SystemFileAssociations\${EXT}\shell"
  !insertmacro dropIfEmpty "Software\Classes\SystemFileAssociations\${EXT}"
!macroend

!macro forEachExt MACRO
  !insertmacro ${MACRO} ".zip"
  !insertmacro ${MACRO} ".zipx"
  !insertmacro ${MACRO} ".7z"
  !insertmacro ${MACRO} ".rar"
  !insertmacro ${MACRO} ".tar"
  !insertmacro ${MACRO} ".gz"
  !insertmacro ${MACRO} ".tgz"
  !insertmacro ${MACRO} ".bz2"
  !insertmacro ${MACRO} ".tbz2"
  !insertmacro ${MACRO} ".xz"
  !insertmacro ${MACRO} ".txz"
  !insertmacro ${MACRO} ".zst"
  !insertmacro ${MACRO} ".cab"
  !insertmacro ${MACRO} ".lzh"
  !insertmacro ${MACRO} ".arj"
  !insertmacro ${MACRO} ".wim"
  !insertmacro ${MACRO} ".iso"
  !insertmacro ${MACRO} ".alz"
  !insertmacro ${MACRO} ".egg"
  !insertmacro ${MACRO} ".001"
!macroend

; Kinds besides .zip that can be given to the app under "연결 프로그램" and "기본 앱".
!macro forEachOther MACRO
  !insertmacro ${MACRO} ".7z"
  !insertmacro ${MACRO} ".rar"
  !insertmacro ${MACRO} ".alz"
  !insertmacro ${MACRO} ".egg"
!macroend

!macro offer EXT
  WriteRegStr HKCU "Software\Classes\Applications\Dotori.exe\SupportedTypes" "${EXT}" ""
  WriteRegStr HKCU "Software\Classes\${EXT}\OpenWithProgids" "Dotori.archive" ""
  WriteRegStr HKCU "Software\Dotori\Capabilities\FileAssociations" "${EXT}" "Dotori.archive"
!macroend

!macro withdraw EXT
  DeleteRegValue HKCU "Software\Classes\${EXT}\OpenWithProgids" "Dotori.archive"
  !insertmacro dropIfEmpty "Software\Classes\${EXT}\OpenWithProgids"
  !insertmacro dropIfEmpty "Software\Classes\${EXT}"
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\${EXT}\UserChoice" "ProgId"
  ${if} $0 == "Dotori.archive"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\${EXT}\UserChoice"
  ${endif}
!macroend

!macro customInstall
  ; Left over from the script that installed version 0.1.
  Delete "$INSTDIR\uninstall.ps1"
  Delete "$INSTDIR\zip-file.ico"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Dotori"

  ; Offered under "연결 프로그램" and "기본 앱". Windows leaves the choice itself to the user.
  WriteRegStr HKCU "Software\Classes\Dotori.zip" "" "ZIP 압축 파일"
  WriteRegStr HKCU "Software\Classes\Dotori.zip\DefaultIcon" "" "$INSTDIR\resources\zip-file.ico,0"
  WriteRegStr HKCU "Software\Classes\Dotori.zip\Application" "ApplicationName" "도토리"
  WriteRegStr HKCU "Software\Classes\Dotori.zip\Application" "ApplicationIcon" "$INSTDIR\Dotori.exe,0"
  WriteRegStr HKCU "Software\Classes\Dotori.zip\shell\open\command" "" '"$INSTDIR\Dotori.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\Dotori.archive" "" "압축 파일"
  WriteRegStr HKCU "Software\Classes\Dotori.archive\DefaultIcon" "" "$INSTDIR\resources\zip-file.ico,0"
  WriteRegStr HKCU "Software\Classes\Dotori.archive\Application" "ApplicationName" "도토리"
  WriteRegStr HKCU "Software\Classes\Dotori.archive\Application" "ApplicationIcon" "$INSTDIR\Dotori.exe,0"
  WriteRegStr HKCU "Software\Classes\Dotori.archive\shell\open\command" "" '"$INSTDIR\Dotori.exe" "%1"'
  !insertmacro forEachOther offer
  WriteRegStr HKCU "Software\Classes\Applications\Dotori.exe" "FriendlyAppName" "도토리"
  WriteRegStr HKCU "Software\Classes\Applications\Dotori.exe\SupportedTypes" ".zip" ""
  WriteRegStr HKCU "Software\Classes\Applications\Dotori.exe\shell\open\command" "" '"$INSTDIR\Dotori.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\.zip\OpenWithProgids" "Dotori.zip" ""
  WriteRegStr HKCU "Software\Dotori\Capabilities" "ApplicationName" "도토리"
  WriteRegStr HKCU "Software\Dotori\Capabilities" "ApplicationDescription" "압축 파일을 열고 만듭니다."
  WriteRegStr HKCU "Software\Dotori\Capabilities" "ApplicationIcon" "$INSTDIR\Dotori.exe,0"
  WriteRegStr HKCU "Software\Dotori\Capabilities\FileAssociations" ".zip" "Dotori.zip"
  WriteRegStr HKCU "Software\RegisteredApplications" "Dotori" "Software\Dotori\Capabilities"

  ; Right-click menu of archives, and of every file and folder.
  !insertmacro forEachExt addMenu
  WriteRegStr HKCU "Software\Classes\AllFilesystemObjects\shell\DotoriPack" "MUIVerb" "도토리로 압축하기"
  WriteRegStr HKCU "Software\Classes\AllFilesystemObjects\shell\DotoriPack" "Icon" "$INSTDIR\Dotori.exe,0"
  WriteRegStr HKCU "Software\Classes\AllFilesystemObjects\shell\DotoriPack\command" "" '"$INSTDIR\Dotori.exe" --pack "%1"'
  ; Windows hides the entry above when more than 15 files are selected. "보내기" has no such limit.
  CreateShortCut "$SENDTO\도토리로 압축하기.lnk" "$INSTDIR\Dotori.exe" "--pack" "$INSTDIR\Dotori.exe" 0
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro forEachExt removeMenu
    DeleteRegKey HKCU "Software\Classes\AllFilesystemObjects\shell\DotoriPack"
    !insertmacro dropIfEmpty "Software\Classes\AllFilesystemObjects\shell"
    !insertmacro dropIfEmpty "Software\Classes\AllFilesystemObjects"
    Delete "$SENDTO\도토리로 압축하기.lnk"
    !insertmacro forEachOther withdraw
    DeleteRegKey HKCU "Software\Classes\Dotori.archive"
    DeleteRegKey HKCU "Software\Classes\Dotori.zip"
    DeleteRegKey HKCU "Software\Classes\Applications\Dotori.exe"
    DeleteRegKey HKCU "Software\Dotori"
    DeleteRegValue HKCU "Software\Classes\.zip\OpenWithProgids" "Dotori.zip"
    DeleteRegValue HKCU "Software\RegisteredApplications" "Dotori"
    ; Without this, .zip would stay tied to a program that no longer exists.
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.zip\UserChoice" "ProgId"
    ${if} $0 == "Dotori.zip"
      DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.zip\UserChoice"
    ${endif}
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
  ${endif}
!macroend
