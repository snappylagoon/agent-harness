# Windows UI Automation helpers for the live browser-skill run (docs/BROWSER.md, "Live run in the native pane").
# Dot-source it, then: Use-App <pid>; Show-Ui; Click-Ui "New session"; Set-Ui "Message" "text".
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class UiaNative {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(int f, int x, int y, int d, int e);
}
"@
$script:AE = [System.Windows.Automation.AutomationElement]
$script:Win = $null
function Use-App([int]$ProcessId) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($AE::ProcessIdProperty, $ProcessId)
  $found = $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)
  foreach ($w in $found) { if ($w.Current.Name -eq "Agent Harness") { $script:Win = $w } }
  if ($null -eq $script:Win) { throw "STALE: no Agent Harness window for pid $ProcessId" }
  [UiaNative]::ShowWindow([IntPtr]$script:Win.Current.NativeWindowHandle, 9) | Out-Null
  [UiaNative]::SetForegroundWindow([IntPtr]$script:Win.Current.NativeWindowHandle) | Out-Null
}
function Get-Ui { $script:Win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) }
function Show-Ui([string]$Filter = "") {
  foreach ($e in Get-Ui) {
    $c = $e.Current; $t = $c.ControlType.ProgrammaticName -replace "ControlType\.", ""
    if ($t -in @("Pane", "Custom") -and $c.Name -eq "") { continue }
    $r = $c.BoundingRectangle; $xy = if ([double]::IsInfinity($r.X)) { "-" } else { "$([int]$r.X),$([int]$r.Y)" }; $line = "$t | $($c.Name) | $($c.AutomationId) | $xy"
    if ($Filter -eq "" -or $line -match $Filter) { $line }
  }
}
function Find-Ui([string]$Name, [string]$Type = "", [switch]$Like) {
  foreach ($e in Get-Ui) {
    $c = $e.Current; $t = $c.ControlType.ProgrammaticName -replace "ControlType\.", ""
    $ok = if ($Like) { $c.Name -like $Name } else { $c.Name -eq $Name }
    if ($ok -and ($Type -eq "" -or $t -eq $Type) -and -not $c.IsOffscreen) { return $e }
  }
  return $null
}
function Click-Ui([string]$Name, [string]$Type = "", [switch]$Like, [switch]$Mouse) {
  $e = Find-Ui $Name $Type -Like:$Like
  if ($null -eq $e) { throw "STALE: no element '$Name' $Type" }
  if (-not $Mouse) { try { $p = $e.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern); $p.Invoke(); return } catch {} }
  try { $p = $e.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern); $p.Select(); return } catch {}
  try { $p = $e.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern); $p.Toggle(); return } catch {}
  $r = $e.Current.BoundingRectangle
  [UiaNative]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) | Out-Null
  [UiaNative]::mouse_event(2, 0, 0, 0, 0); [UiaNative]::mouse_event(4, 0, 0, 0, 0)
}
function Set-Ui([string]$Name, [string]$Text, [string]$Type = "Edit", [switch]$Like) {
  $e = Find-Ui $Name $Type -Like:$Like
  if ($null -eq $e) { throw "STALE: no element '$Name' $Type" }
  $e.SetFocus()
  try { $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Text) }
  catch { [System.Windows.Forms.SendKeys]::SendWait("^a"); [System.Windows.Forms.SendKeys]::SendWait($Text.Replace("{", "{{}").Replace("}", "{}}").Replace("+", "{+}").Replace("^", "{^}").Replace("%", "{%}").Replace("~", "{~}").Replace("(", "{(}").Replace(")", "{)}")) }
}
function Scroll-Ui([string]$Name, [string]$Type = "") {
  foreach ($e in Get-Ui) {
    $c = $e.Current; $t = $c.ControlType.ProgrammaticName -replace "ControlType\.", ""
    if ($c.Name -eq $Name -and ($Type -eq "" -or $t -eq $Type)) { try { $e.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView(); return } catch { throw "STALE: cannot scroll to '$Name'" } }
  }
  throw "STALE: no element '$Name' to scroll to"
}
