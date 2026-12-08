; Restrodine for Windows: extra installer steps (included by electron-builder's NSIS script).

!include LogicLib.nsh

; Before files are replaced (an update) or removed: stop Restrodine's own database and local server, which
; keep files in the install folder open. Only Restrodine's processes are touched: pg_ctl stops the database in
; Restrodine's data folder, and restrodine-desktop.exe is ours alone.
!macro stopRestrodineServices
  ${If} ${FileExists} "$INSTDIR\resources\pgsql\bin\pg_ctl.exe"
    nsExec::Exec '"$INSTDIR\resources\pgsql\bin\pg_ctl.exe" stop -D "$APPDATA\Restrodine\pgdata" -m fast -w -t 20'
  ${EndIf}
  nsExec::Exec 'taskkill /F /IM restrodine-desktop.exe'
  ; The app window itself too (a copy stuck on a startup error otherwise makes setup say "Restrodine cannot be
  ; closed"), with everything it started (/T). The installer is Restrodine-Setup-*.exe, so it is not matched.
  nsExec::Exec 'taskkill /F /T /IM Restrodine.exe'
  Sleep 1500
!macroend

!macro customInit
  !insertmacro stopRestrodineServices
!macroend

!macro customUnInit
  !insertmacro stopRestrodineServices
!macroend

; The database needs the Microsoft Visual C++ runtime (2015-2022, x64). Most computers have it; when one
; doesn't, Microsoft's own installer adds it (this asks for administrator approval).
!macro customInstall
  ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
  ${If} $0 != 1
    DetailPrint "Installing the Microsoft Visual C++ runtime..."
    File "/oname=$PLUGINSDIR\vc_redist.x64.exe" "${BUILD_RESOURCES_DIR}\vc_redist.x64.exe"
    ExecWait '"$PLUGINSDIR\vc_redist.x64.exe" /install /quiet /norestart' $1
    DetailPrint "Visual C++ runtime installer finished ($1)"
  ${EndIf}
!macroend
