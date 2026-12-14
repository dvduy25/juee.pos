@echo off
setlocal
set "JUEE_INSTALL=%LOCALAPPDATA%\Programs\JUEE POS Offline"
set "JUEE_SOURCE=%~dp0JUEE POS Offline"
if not exist "%JUEE_SOURCE%\JUEE POS Offline.exe" (
  echo Extract the entire ZIP file before running this installer.
  pause
  exit /b 1
)
robocopy "%JUEE_SOURCE%" "%JUEE_INSTALL%" /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP
if errorlevel 8 (
  echo Could not install JUEE POS. Close any open JUEE POS windows and try again.
  pause
  exit /b 1
)
powershell.exe -NoProfile -NonInteractive -Command "$src = Join-Path $env:JUEE_INSTALL 'JUEE POS Offline.exe'; $dir = [Environment]::GetFolderPath('Programs'); $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $dir 'JUEE POS Offline.lnk')); $shortcut.TargetPath = $src; $shortcut.WorkingDirectory = $env:JUEE_INSTALL; $shortcut.IconLocation = (Join-Path $env:JUEE_INSTALL 'resources\app\mark.ico'); $shortcut.Save()"
start "" "%JUEE_INSTALL%\JUEE POS Offline.exe"
