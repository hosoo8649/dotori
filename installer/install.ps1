# Installs for the current user only. No administrator rights needed.
$ErrorActionPreference = 'Stop'
$name = '도토리'; $id = 'Dotori'
$dir = "$env:LOCALAPPDATA\Programs\$id"; $exe = "$dir\$id.exe"
$log = "$PSScriptRoot\install.log"
function Write-Step($text) { $text; Add-Content -LiteralPath $log -Value $text -Encoding UTF8 }
Set-Content -LiteralPath $log -Value "START $(Get-Date -Format s)" -Encoding UTF8
try {
  $src = "$PSScriptRoot\..\release\$id-win32-x64"
  if (-not (Test-Path -LiteralPath "$src\$id.exe")) { throw 'run "npm run package" first' }
  if (Get-Process $id -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) { throw 'the app is running, close it first' }
  if (Test-Path -LiteralPath $dir) {
    if (-not (Test-Path -LiteralPath $exe)) { throw "$dir already exists and is not this app" }
    Remove-Item -LiteralPath $dir -Recurse -Force
  }
  Copy-Item -LiteralPath $src -Destination $dir -Recurse
  Copy-Item "$PSScriptRoot\..\public\zip-file.ico", "$PSScriptRoot\uninstall.ps1" $dir
  Write-Step "COPIED   $dir"

  $s = (New-Object -ComObject WScript.Shell).CreateShortcut("$env:TEMP\$id.lnk")
  $s.TargetPath = $exe; $s.WorkingDirectory = $dir; $s.IconLocation = "$exe,0"; $s.Save()
  # WScript.Shell cannot save to a Korean file name on every system, so the link is renamed afterwards.
  Move-Item -LiteralPath "$env:TEMP\$id.lnk" -Destination "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\$name.lnk" -Force
  Write-Step 'SHORTCUT Start menu'

  $open = "`"$exe`" `"%1`""
  $size = [int]((Get-ChildItem -LiteralPath $dir -Recurse -File | Measure-Object Length -Sum).Sum / 1KB)
  $keys = [ordered]@{
    "Software\Classes\$id.zip" = @{ '' = 'ZIP 압축 파일' }
    "Software\Classes\$id.zip\DefaultIcon" = @{ '' = "$dir\zip-file.ico,0" }
    "Software\Classes\$id.zip\Application" = @{ ApplicationName = $name; ApplicationIcon = "$exe,0" }
    "Software\Classes\$id.zip\shell\open\command" = @{ '' = $open }
    "Software\Classes\Applications\$id.exe" = @{ FriendlyAppName = $name }
    "Software\Classes\Applications\$id.exe\SupportedTypes" = @{ '.zip' = '' }
    "Software\Classes\Applications\$id.exe\shell\open\command" = @{ '' = $open }
    'Software\Classes\.zip\OpenWithProgids' = @{ "$id.zip" = '' }
    "Software\$id\Capabilities" = @{ ApplicationName = $name; ApplicationDescription = '압축 파일을 열고 만듭니다.'; ApplicationIcon = "$exe,0" }
    "Software\$id\Capabilities\FileAssociations" = @{ '.zip' = "$id.zip" }
    'Software\RegisteredApplications' = @{ $id = "Software\$id\Capabilities" }
    "Software\Microsoft\Windows\CurrentVersion\Uninstall\$id" = @{
      DisplayName = $name; DisplayIcon = "$exe,0"; DisplayVersion = (Get-Item $exe).VersionInfo.ProductVersion; InstallLocation = $dir
      EstimatedSize = $size; NoModify = 1; NoRepair = 1
      UninstallString = "powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File `"$dir\uninstall.ps1`""
    }
  }
  foreach ($path in $keys.Keys) {
    $k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($path)
    foreach ($n in $keys[$path].Keys) { $k.SetValue($n, $keys[$path][$n]) }
    $k.Close()
  }
  Write-Step 'REGISTERED .zip'
  Add-Type -Namespace Win -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, IntPtr a, IntPtr b);'
  [Win.Shell]::SHChangeNotify(0x08000000, 0x1000, [IntPtr]::Zero, [IntPtr]::Zero)
  Write-Step 'DONE'
} catch { Write-Step "FAILED   $($_.Exception.Message)" }
Write-Step 'END'
