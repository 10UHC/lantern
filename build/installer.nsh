!define SMI "Software\Clients\StartMenuInternet\Lantern"

!macro customInstall
  WriteRegStr HKCU "Software\Classes\LanternHTML" "" "Lantern HTML Document"
  WriteRegStr HKCU "Software\Classes\LanternHTML\DefaultIcon" "" "$appExe,0"
  WriteRegStr HKCU "Software\Classes\LanternHTML\shell\open\command" "" '"$appExe" "%1"'
  WriteRegStr HKCU "${SMI}" "" "Lantern"
  WriteRegStr HKCU "${SMI}\DefaultIcon" "" "$appExe,0"
  WriteRegStr HKCU "${SMI}\shell\open\command" "" '"$appExe"'
  WriteRegStr HKCU "${SMI}\Capabilities" "ApplicationName" "Lantern"
  WriteRegStr HKCU "${SMI}\Capabilities" "ApplicationDescription" "Lantern web browser"
  WriteRegStr HKCU "${SMI}\Capabilities" "ApplicationIcon" "$appExe,0"
  WriteRegStr HKCU "${SMI}\Capabilities\StartMenu" "StartMenuInternet" "Lantern"
  WriteRegStr HKCU "${SMI}\Capabilities\URLAssociations" "http" "LanternHTML"
  WriteRegStr HKCU "${SMI}\Capabilities\URLAssociations" "https" "LanternHTML"
  WriteRegStr HKCU "${SMI}\Capabilities\FileAssociations" ".htm" "LanternHTML"
  WriteRegStr HKCU "${SMI}\Capabilities\FileAssociations" ".html" "LanternHTML"
  WriteRegStr HKCU "Software\RegisteredApplications" "Lantern" "${SMI}\Capabilities"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegValue HKCU "Software\RegisteredApplications" "Lantern"
  DeleteRegKey HKCU "${SMI}"
  DeleteRegKey HKCU "Software\Classes\LanternHTML"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
