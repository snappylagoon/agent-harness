param([switch]$Verify, [string]$JobName, [int]$OwnerId, [string]$OwnerBirth, [int]$TargetId, [string]$TargetBirth,
      [int]$WebviewId, [string]$WebviewBirth, [int]$CallerId)
$ErrorActionPreference='Stop'
if (-not ('ComposerJobProof' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ComposerJobProof {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr OpenJobObjectW(uint access, bool inherit, string name);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
}
'@
}
function Confirm-ComposerOwnership([string]$Name, [int]$Owner, [string]$Birth, [int]$App, [string]$AppBirth, [int]$Browser, [string]$BrowserBirth, [int]$Caller) {
  if ($Name -cnotmatch '^Local\\agha-composer-[a-f0-9]{32}$' -or $Owner -le 0 -or $Caller -le 0 -or
      $App -le 0 -or $Browser -le 0 -or $App -eq $Browser -or $Owner -in @($App,$Browser,$Caller) -or $Birth -cnotmatch '^[1-9][0-9]{9,19}$') { throw 'Owned launch proof missing' }
  $job=[ComposerJobProof]::OpenJobObjectW(4,$false,$Name)
  if ($job -eq [IntPtr]::Zero) { throw 'Owned launch job unavailable' }
  $processes=@()
  try {
    foreach ($entry in @(@($Owner,$Birth),@($App,$AppBirth),@($Browser,$BrowserBirth),@($Caller,''))) {
      $process=[Diagnostics.Process]::GetProcessById([int]$entry[0]); $processes+=,$process; $null=$process.Handle
      if ($process.HasExited -or ($entry[1] -ne '' -and $process.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $entry[1])) { throw 'Owned launch process changed' }
      if ($process.Id -ne $Owner) {
        $member=$false
        if (-not [ComposerJobProof]::IsProcessInJob($process.Handle,$job,[ref]$member) -or -not $member) { throw 'App, browser and caller must share the named owned launch job' }
      }
    }
  } finally { foreach ($process in $processes) { $process.Dispose() }; $null=[ComposerJobProof]::CloseHandle($job) }
}
if ($Verify) {
  Confirm-ComposerOwnership $JobName $OwnerId $OwnerBirth $TargetId $TargetBirth $WebviewId $WebviewBirth $CallerId
  [Console]::Out.WriteLine('COMPOSER_OWNERSHIP verified')
}
