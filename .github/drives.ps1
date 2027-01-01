# Drives for tests/drives.test.cjs, made of files. Only for a computer that is thrown away afterwards.
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw 'This formats drives and shares a folder. It is meant for GitHub Actions only.' }
$root = Join-Path $env:RUNNER_TEMP 'drives'
New-Item -ItemType Directory -Force $root | Out-Null
foreach ($d in @{ Letter = 'R'; Fs = 'FAT32'; MB = 12288; Name = 'DOTORI_FAT' }, @{ Letter = 'S'; Fs = 'exFAT'; MB = 2048; Name = 'DOTORI_EXFAT' }, @{ Letter = 'T'; Fs = 'NTFS'; MB = 160; Name = 'DOTORI_SMALL' }) {
  $file = Join-Path $root "$($d.Letter).vhdx"
  "create vdisk file=`"$file`" maximum=$($d.MB) type=expandable" | Out-File "$root\make.txt" -Encoding ascii
  diskpart /s "$root\make.txt" | Out-Null
  Mount-DiskImage -ImagePath $file | Out-Null
  $disk = Get-DiskImage -ImagePath $file | Get-Disk
  if ($disk.BusType -ne 'File Backed Virtual' -or $disk.PartitionStyle -ne 'RAW') { throw "Not the new drive: $($disk.BusType) $($disk.PartitionStyle)" }
  Initialize-Disk -Number $disk.Number -PartitionStyle MBR
  New-Partition -DiskNumber $disk.Number -UseMaximumSize -DriveLetter $d.Letter | Out-Null
  Format-Volume -DriveLetter $d.Letter -FileSystem $d.Fs -Confirm:$false | Out-Null
  "$($d.Name)=$($d.Letter):\" | Out-File $env:GITHUB_ENV -Append -Encoding utf8
}
New-Item -ItemType Directory -Force "$root\shared" | Out-Null
New-SmbShare -Name dotori -Path "$root\shared" -FullAccess "$env:COMPUTERNAME\$env:USERNAME" | Out-Null
"DOTORI_NET=\\localhost\dotori" | Out-File $env:GITHUB_ENV -Append -Encoding utf8
Get-Volume | Format-Table DriveLetter, FileSystem, DriveType, Size, SizeRemaining
Get-ChildItem \\localhost\dotori
