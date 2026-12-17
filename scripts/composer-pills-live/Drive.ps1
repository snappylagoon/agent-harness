# One person action on the real desktop window for the composer pills proof (scripts/ComposerPillsLive.ts), by Windows UI Automation and real keystrokes:
#   powershell -File Drive.ps1 -AppPid <pid> -Action Prepare|Type|Key|WaitFor|Dump|Shot|Send [-Text ...] [-Model "*Claude Haiku 5.5*"] [-Seconds 20]
# Prepare: new chat on the model, Full access (nothing is typed or sent). Type: real keystrokes into the composer box. Key: one SendKeys key such as {ENTER}.
# WaitFor: an element whose name matches -Text (wildcards) shows within -Seconds; prints its control type. Shot: a PNG of the app window to the path in -Text.
# Every wait is bounded; a missing control prints `STALE: <what>` and exits 1. Uia.ps1 of the browser-live run is used as it is.
param([int]$AppPid, [string]$Action, [string]$Text = "", [string]$Model = "*Claude Haiku 5.5*", [int]$Seconds = 20)
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "..\browser-live\Uia.ps1")
Add-Type -AssemblyName System.Drawing
function Wait-Ui([string]$Name, [string]$Type = "", [switch]$Like, [int]$Seconds = 20) {
  $end = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $end) { $e = Find-Ui $Name $Type -Like:$Like; if ($null -ne $e) { return $e }; Start-Sleep -Milliseconds 400 }
  throw "STALE: no element '$Name' $Type after $Seconds s"
}
function Escape-Keys([string]$Value) { $Value.Replace("{", "{{}").Replace("}", "{}}").Replace("+", "{+}").Replace("^", "{^}").Replace("%", "{%}").Replace("~", "{~}").Replace("(", "{(}").Replace(")", "{)}") }
try {
  Use-App $AppPid
  switch ($Action) {
    "Prepare" {
      Wait-Ui "New session" Hyperlink | Out-Null; Click-Ui "New session" Hyperlink; Start-Sleep 2
      $picked = $false
      if ($null -ne (Find-Ui $Model Button -Like) -and $null -eq (Find-Ui "Search models" Edit)) { $picked = $true }
      for ($try = 1; $try -le 4 -and -not $picked; $try++) {
        Wait-Ui "Choose model" Button | Out-Null; Click-Ui "Choose model" Button; Start-Sleep 1.5
        try { Wait-Ui $Model Button -Like -Seconds 12 | Out-Null; Click-Ui $Model Button -Like; $picked = $true }
        catch { [System.Windows.Forms.SendKeys]::SendWait("{ESC}"); Start-Sleep 2 }
      }
      if (-not $picked) { throw "STALE: the model picker never listed $Model" }
      Start-Sleep 1
      Click-Ui "Permissions: *" Button -Like; Start-Sleep 1; Wait-Ui "Full access" RadioButton | Out-Null; Click-Ui "Full access" RadioButton; Start-Sleep 1
    }
    "Type" {
      $box = Wait-Ui "Message" Edit; $box.SetFocus(); Start-Sleep 0.4
      [System.Windows.Forms.SendKeys]::SendWait("^{END}"); Start-Sleep 0.2
      foreach ($ch in $Text.ToCharArray()) { [System.Windows.Forms.SendKeys]::SendWait((Escape-Keys ([string]$ch))); Start-Sleep -Milliseconds 60 }
    }
    "Key" { [System.Windows.Forms.SendKeys]::SendWait($Text) }
    "WaitFor" {
      $e = Wait-Ui $Text "" -Like -Seconds $Seconds
      $c = $e.Current; $type = $c.ControlType.ProgrammaticName -replace "ControlType\.", ""
      "found $type | $($c.Name)"
    }
    "Dump" { Show-Ui $Text }
    "Shot" {
      $r = $script:Win.Current.BoundingRectangle
      $bmp = New-Object System.Drawing.Bitmap([int]$r.Width, [int]$r.Height)
      $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen([int]$r.X, [int]$r.Y, 0, 0, $bmp.Size); $g.Dispose()
      $bmp.Save($Text, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
    }
    "Send" { Wait-Ui "Send" Button | Out-Null; Click-Ui "Send" Button }
    default { throw "unknown action $Action" }
  }
  "done $Action"
} catch { Write-Output $_.Exception.Message; exit 1 }
