# One person action on the real desktop window, by Windows UI Automation (docs/BROWSER.md, "Live run in the native pane"). Called by scripts/BrowserLive.ts:
#   powershell -File Drive.ps1 -AppPid <pid> -Action NewChat|Consent|Send|NewProject [-Text ...] [-Origins "a,b"] [-Model "Claude Haiku 5.5"]
# Every wait is bounded; a missing control prints `STALE: <what>` and exits 1.
param([int]$AppPid, [string]$Action, [string]$Text = "", [string]$Origins = "", [string]$Model = "Claude Haiku 5.5")  # -Model: the picker's button name, wildcards allowed (the first match is taken)
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "Uia.ps1")
function Wait-Ui([string]$Name, [string]$Type = "", [switch]$Like, [int]$Seconds = 20) {
  $end = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $end) { $e = Find-Ui $Name $Type -Like:$Like; if ($null -ne $e) { return $e }; Start-Sleep -Milliseconds 400 }
  throw "STALE: no element '$Name' $Type after $Seconds s"
}
try {
  Use-App $AppPid
  switch ($Action) {
    "NewChat" {
      Wait-Ui "New session" Hyperlink | Out-Null; Click-Ui "New session" Hyperlink; Start-Sleep 2
      $picked = $false
      # a new session may already carry the last model: the composer button then shows its name, and pressing it would close the picker
      if ($null -ne (Find-Ui $Model Button -Like) -and $null -eq (Find-Ui "Search models" Edit)) { $picked = $true }
      for ($try = 1; $try -le 4 -and -not $picked; $try++) {
        Wait-Ui "Choose model" Button | Out-Null; Click-Ui "Choose model" Button; Start-Sleep 1.5
        try { Wait-Ui $Model Button -Like -Seconds 12 | Out-Null; Click-Ui $Model Button -Like; $picked = $true }
        catch { [System.Windows.Forms.SendKeys]::SendWait("{ESC}"); Start-Sleep 2 }
      }
      if (-not $picked) { throw "STALE: the model picker never listed $Model" }
      Start-Sleep 1
      Click-Ui "Permissions: *" Button -Like; Start-Sleep 1; Wait-Ui "Full access" RadioButton | Out-Null; Click-Ui "Full access" RadioButton; Start-Sleep 1
      Set-Ui "Message" $Text; Start-Sleep 0.5; Click-Ui "Send" Button
    }
    "Send" { Wait-Ui "Message" Edit | Out-Null; Set-Ui "Message" $Text; Start-Sleep 0.5; Click-Ui "Send" Button }
    "Consent" {
      $row = Wait-Ui "More options for*" Button -Like; Click-Ui "More options for*" Button -Like; Start-Sleep 1
      Wait-Ui "Automation scripts" MenuItem | Out-Null; Click-Ui "Automation scripts" MenuItem; Start-Sleep 1.5
      Wait-Ui "Browser consent" TabItem | Out-Null; Click-Ui "Browser consent" TabItem; Start-Sleep 1.5
      Set-Ui "Approved origins" ($Origins -replace ",", "`n") Edit; Start-Sleep 0.5
      $combo = Wait-Ui "Expires after" ComboBox; $combo.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand(); Start-Sleep 0.8
      Click-Ui "10 minutes" ListItem; Start-Sleep 0.8
      Wait-Ui "Review consent" Button | Out-Null; Click-Ui "Review consent" Button; Start-Sleep 1
      Wait-Ui "Approve browser access" Button | Out-Null; Click-Ui "Approve browser access" Button; Start-Sleep 2.5
      $end = (Get-Date).AddSeconds(20); $ok = $false; while ((Get-Date) -lt $end -and -not $ok) { foreach ($e in Get-Ui) { if ($e.Current.Name -eq "Revoke consent") { $ok = $true } }; if (-not $ok) { Start-Sleep -Milliseconds 500 } }; if (-not $ok) { throw "STALE: consent was not approved (no Revoke consent control)" }
      Click-Ui "Close" Button
    }
    default { throw "unknown action $Action" }
  }
  "done $Action"
} catch { Write-Output $_.Exception.Message; exit 1 }


