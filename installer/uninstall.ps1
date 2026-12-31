# Removes the app and everything install.ps1 registered.
$ErrorActionPreference = 'Stop'
$name = '도토리'; $id = 'Dotori'
$dir = "$env:LOCALAPPDATA\Programs\$id"
Set-Location $env:TEMP
Get-Process $id -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq "$dir\$id.exe" } | Stop-Process -Force
$cu = [Microsoft.Win32.Registry]::CurrentUser
foreach ($path in "Software\Classes\$id.zip", "Software\Classes\Applications\$id.exe", "Software\$id", "Software\Microsoft\Windows\CurrentVersion\Uninstall\$id") { $cu.DeleteSubKeyTree($path, $false) }
foreach ($pair in @('Software\Classes\.zip\OpenWithProgids', "$id.zip"), @('Software\RegisteredApplications', $id)) {
  $k = $cu.OpenSubKey($pair[0], $true); if ($k) { $k.DeleteValue($pair[1], $false); $k.Close() }
}
# Without this, .zip would stay tied to a program that no longer exists.
$ext = 'Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.zip'
$choice = $cu.OpenSubKey("$ext\UserChoice")
if ($choice) {
  $prog = $choice.GetValue('ProgId'); $choice.Close()
  if ($prog -eq "$id.zip") { $k = $cu.OpenSubKey($ext, $true); $k.DeleteSubKey('UserChoice'); $k.Close() }
}
Remove-Item -LiteralPath "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\$name.lnk" -Force -ErrorAction SilentlyContinue
if (Test-Path -LiteralPath "$dir\$id.exe") { Start-Sleep -Milliseconds 500; Remove-Item -LiteralPath $dir -Recurse -Force }
Add-Type -Namespace Win -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, IntPtr a, IntPtr b);'
[Win.Shell]::SHChangeNotify(0x08000000, 0x1000, [IntPtr]::Zero, [IntPtr]::Zero)
