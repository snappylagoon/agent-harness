# UIA liveness probe of one desktop instance (used by scripts/stress/App.ts). It only reads: no click, no typing, no foreground.
# Prints one JSON line: {"ok":true,"ms":123} or {"ok":false,"ms":123,"error":"..."}.
param([Parameter(Mandatory = $true)][int]$AppPid, [string]$Slug = "")
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "..\browser-live\Uia.ps1")
$watch = [System.Diagnostics.Stopwatch]::StartNew()
function Write-Result([bool]$Ok, [string]$Err = "") {
  $row = [ordered]@{ ok = $Ok; ms = [int]$watch.ElapsedMilliseconds }
  if ($Err -ne "") { $row.error = $Err }
  Write-Output ($row | ConvertTo-Json -Compress)
}
try {
  $cond = New-Object System.Windows.Automation.PropertyCondition($AE::ProcessIdProperty, $AppPid)
  $title = if ($Slug -eq "") { "Agent Harness*" } else { "Agent Harness [$Slug]" }
  $script:Win = $null
  foreach ($w in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)) {
    if ($w.Current.Name -like $title) { $script:Win = $w }
  }
  if ($null -eq $script:Win) { Write-Result $false "no window named '$title' for pid $AppPid"; exit 0 }
  $found = Find-Ui "New session" Hyperlink
  if ($null -eq $found) { Write-Result $false "no visible 'New session' link"; exit 0 }
  Write-Result $true
} catch { Write-Result $false $_.Exception.Message }
