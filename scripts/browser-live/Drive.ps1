
param([int]$AppPid, [string]$Action, [string]$Text = "", [string]$Origins = "", [string]$Model = "Claude Haiku 5.5", [string]$Effort = "", [string]$AppPath = "", [string]$AppStartedAt = "", [string]$WindowHandle = "", [int]$BrowserPid, [string]$BrowserStartedAt = "", [string]$Assistant = "", [string]$Prompt = "", [string]$DraftSurface = "", [string]$DraftEditor = "", [string]$OwnedFlow = "", [string]$ObserverPipe = "", [string]$ObserverRun = "", [string]$ObserverPid = "", [string]$ObserverStartedAt = "", [string]$OwnedJob = "", [int]$LaunchOwner, [string]$LaunchOwnerBirth = "")
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "Uia.ps1")
function Wait-Ui([string]$Name, [string]$Type = "", [switch]$Like, [int]$Seconds = 20) {
  $end = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $end) { $e = Find-Ui $Name $Type -Like:$Like; if ($null -ne $e) { return $e }; Start-Sleep -Milliseconds 400 }
  throw "STALE: no element '$Name' $Type after $Seconds s"
}
# Explicit test-window mode has no mouse, SendKeys or permission changes.
function Assert-ComposerTarget {
  $p = [Diagnostics.Process]::GetProcessById($AppPid)
  if (-not [IO.Path]::IsPathRooted($AppPath) -or $p.MainModule.FileName -ine $AppPath -or
      $p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $AppStartedAt) { throw 'Test process identity changed' }
  $browser = [Diagnostics.Process]::GetProcessById($BrowserPid)
  if ($browser.HasExited -or $browser.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $BrowserStartedAt -or
      $p.StartTime.ToUniversalTime() -lt [DateTime]::UtcNow.AddMinutes(-10)) { throw 'Browser identity changed or test launch is stale' }
  $cond = New-Object System.Windows.Automation.PropertyCondition($AE::ProcessIdProperty, $AppPid)
  $wins = @($AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $cond) | Where-Object { $_.Current.Name -ceq 'Agent Harness' })
  if ($wins.Count -ne 1 -or $wins[0].Current.NativeWindowHandle.ToString() -cne $WindowHandle) { throw 'Missing, replaced or ambiguous attested test app window' }
  if ($null -ne $script:Win -and $script:Win.Current.NativeWindowHandle -ne $wins[0].Current.NativeWindowHandle) { throw 'Test window replaced' }
  $script:Win = $wins[0]
  if ($Action -ne 'Quit') {
    if ($script:FinalAuthorization) { Assert-CurrentComposerGrant $script:FinalAuthorization } else { $null=Request-ComposerAuthorization }
    $fault=[ComposerErrorProbe]::Read($script:Win)
    if ($fault -ne '') { throw "Composer UI observation refused: $fault" }
  }
}
function Wait-ComposerControl([string[]]$Names, [string[]]$Types, [switch]$Pressed) {
  $end=(Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $end) {
    Assert-ComposerTarget
    $controls=@(Get-Ui | Where-Object {
      $c=$_.Current; $type=$c.ControlType.ProgrammaticName -replace 'ControlType[.]',''
      $c.Name -cin $Names -and $type -in $Types -and -not $c.IsOffscreen
    })
    if ($controls.Count -gt 1) { throw "Ambiguous composer control: $($Names -join '/')" }
    if ($controls.Count -eq 1 -and $controls[0].Current.IsEnabled) {
      if (-not $Pressed -or $controls[0].GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On) { return $controls[0] }
    }
    Start-Sleep -Milliseconds 200
  }
  throw "STALE: composer control not ready: $($Names -join '/')"
}
function Find-ComposerSurface($Editor) {
  # WebView2 exposes nested labelled wrappers; choose the unique editor's nearest
  # named ancestor, never the first globally matching Group.
  $at=$Editor
  for ($depth=0; $null -ne $at -and $depth -lt 128; $depth++) {
    if ($at.Current.ControlType -eq [System.Windows.Automation.ControlType]::Group -and
        $at.Current.Name -cin @('New session','Chat panel') -and -not $at.Current.IsOffscreen) { return $at }
    $at=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($at)
  }
  return $null
}
function Open-ComposerNewSession {
  $control=Wait-ComposerControl @('New session') @('Button','Hyperlink')
  $invoke=$null
  if ($control.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
    $invoke.Invoke(); return
  }
  $expand=$null
  if (-not $control.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$expand)) { throw 'New session has no supported element action' }
  $expand.Expand()
  $end=(Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $end) {
    Assert-ComposerTarget
    $menu=Find-Ui 'New session' Menu
    $editor=Find-Ui 'Message' Edit
    $surface=if ($null -eq $editor) { $null } else { Find-ComposerSurface $editor }
    # The retained native observation navigates directly when Expand is called.
    if ($null -eq $menu -and $null -ne $surface -and $surface.Current.Name -ceq 'New session') {
      $null=Assert-FreshComposer
      return
    }
    if ($null -ne $menu) {
      if ([string]::IsNullOrWhiteSpace($Assistant) -or $Assistant -ceq 'Council') { throw 'Expected default assistant name required' }
      $items=@($menu.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::MenuItem -and $_.Current.Name -ceq $Assistant -and -not $_.Current.IsOffscreen })
      if ($items.Count -gt 1) { throw 'Ambiguous default Assistant menu action' }
      if ($items.Count -eq 1 -and $items[0].Current.IsEnabled) {
        $items[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        return
      }
    }
    Start-Sleep -Milliseconds 200
  }
  throw 'STALE: neither a fresh New session surface nor an enabled unique default Assistant action appeared'
}
function Set-ComposerPicker([bool]$Open) {
  $control=Wait-ComposerControl @('Choose model') @('Button')
  if ($DraftSurface -ne '') {
    $editor=Find-Ui 'Message' Edit
    $surface=if ($null -eq $editor) { $null } else { Find-ComposerSurface $editor }
    Assert-ComposerIdentity $editor $surface
    $scoped=Find-ScopedComposerControl $surface 'Choose model' ([System.Windows.Automation.ControlType]::Button)
    if ($null -eq $scoped -or ($scoped.GetRuntimeId() -join ',') -cne ($control.GetRuntimeId() -join ',')) { throw 'Model trigger is outside the bound composer' }
  }
  $expand=$null
  if ($control.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$expand)) {
    $state=$expand.Current.ExpandCollapseState
    if ($Open -and $state -ne [System.Windows.Automation.ExpandCollapseState]::Expanded) { $expand.Expand() }
    if (-not $Open -and $state -ne [System.Windows.Automation.ExpandCollapseState]::Collapsed) { $expand.Collapse() }
  } else {
    $isOpen=$null -ne (Find-Ui 'Search models' Edit)
    if ($isOpen -ne $Open) { $control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
  }
  $end=(Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $end) {
    if (($null -ne (Find-Ui 'Search models' Edit)) -eq $Open) { return }
    Start-Sleep -Milliseconds 200
  }
  throw 'STALE: model picker did not reach requested expanded state'
}
function Select-ComposerChip([string[]]$Names) {
  $control=Wait-ComposerControl $Names @('Button')
  $toggle=$null
  if ($control.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) {
    if ($toggle.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::Off) { $toggle.Toggle() }
  } else { $control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
  $null=Wait-ComposerControl $Names @('Button') -Pressed
}
function Find-QualifiedModelOption {
  $models=Find-Ui 'Models' Group
  if ($null -eq $models) { return $null }
  $options=@($models.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object {
    $c=$_.Current
    $c.ControlType -eq [System.Windows.Automation.ControlType]::Button -and -not $c.IsOffscreen -and
      $c.Name -ceq $Model
  })
  if ($options.Count -gt 1) { throw 'Ambiguous exact qualified model option' }
  if ($options.Count -eq 1 -and $options[0].Current.IsEnabled) {
    $invoke=$null
    if (-not $options[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) { throw 'Exact qualified model button has no InvokePattern; a ScrollItem wrapper is insufficient' }
    return $options[0]
  }
  return $null
}
function Read-Reasoning {
  $slider=Find-Ui 'Reasoning level' Slider
  if ($null -eq $slider) { return $null }
  $range=$slider.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern).Current
  $label=$slider.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
  if ($range.Minimum -ne 0 -or $range.Maximum -gt 16 -or $range.Value -lt $range.Minimum -or
      $range.Value -gt $range.Maximum -or $range.Value -ne [Math]::Floor($range.Value)) { throw 'Unsupported reasoning range' }
  return @{ Slider=$slider; Index=$range.Value; Maximum=$range.Maximum; Label=$label; ReadOnly=$range.IsReadOnly }
}
function Assert-ComposerSelection([switch]$ModelOnly, [switch]$KeepOpen) {
  # Reopening observes the selected option, not the trigger's empty HelpText.
  Set-ComposerPicker $true
  Set-Ui 'Search models' $Model
  $end=(Get-Date).AddSeconds(20); $stable=0; $previous=''
  while ((Get-Date) -lt $end) {
    $search=Find-Ui 'Search models' Edit
    if ($null -eq $search -or $search.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -cne $Model) { throw 'Exact model search changed' }
    $option=Find-QualifiedModelOption
    $selected=$false
    if ($null -ne $option) {
      $pattern=$null
      if ($option.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { $selected=$pattern.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On }
    }
    $reading=if ($ModelOnly) { $null } else { Read-Reasoning }
    $confirmed=$selected -and ($ModelOnly -or ($null -ne $reading -and $reading.Label -ceq $Effort))
    if ($confirmed) {
      $key=($option.GetRuntimeId() -join ',')+$(if ($ModelOnly) { '' } else { '|' + $reading.Index + '|' + $reading.Label })
      $stable=if ($key -ceq $previous) { $stable+1 } else { 1 }
      if ($stable -ge 2) { if (-not $KeepOpen) { Set-ComposerPicker $false }; return }
      $previous=$key
    } else { $stable=0 }
    Start-Sleep -Milliseconds 200
  }
  throw 'STALE: picker lacks exact qualified selected-option proof or requested reasoning value; search results alone are insufficient'
}
function Assert-NoComposerHazards {
  foreach ($name in @('Stop','Send to Council','Council members')) {
    if ($null -ne (Find-Ui $name Button)) { throw "Busy/Council composer: $name" }
  }
  if (@(Get-Ui | Where-Object { $_.Current.Name -ceq 'Files to attach' }).Count -ne 0) { throw 'Staged attachment group refused' }
  $council = Find-Ui 'Council' Button
  if ($null -ne $council -and $council.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off) { throw 'Council mode refused' }
}
function Assert-EmptyComposer {
  Assert-NoComposerHazards
  $box = Wait-Ui 'Message' Edit
  if ($box.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -cne '') { throw 'Test composer is not empty' }
}
function Find-ScopedComposerControl($Surface, [string]$Name, $Type) {
  $controls=@($Surface.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object {
    $_.Current.Name -ceq $Name -and $_.Current.ControlType -eq $Type -and -not $_.Current.IsOffscreen
  })
  if ($controls.Count -gt 1) { throw "Ambiguous control in bound composer: $Name" }
  if ($controls.Count -eq 1) { return $controls[0] }
  return $null
}
function Assert-ComposerIdentity($Box, $Surface) {
  if ($null -eq $Box -or $null -eq $Surface -or $Surface.Current.Name -cne 'New session') { throw 'Persisted/unknown chat refused: no exposed fresh session identity' }
  if ($DraftSurface -ne '' -or $DraftEditor -ne '') {
    if (($Surface.GetRuntimeId() -join ',') -cne $DraftSurface -or ($Box.GetRuntimeId() -join ',') -cne $DraftEditor) { throw 'Fresh draft surface/editor identity changed' }
  }
}
function Assert-FreshComposer([string]$ExpectedText = '') {
  # NewSessionScreen creates its session ID only on first Send. A persisted
  # Chat panel's empty-state label cannot prove which session it belongs to.
  Assert-ComposerTarget
  Assert-NoComposerHazards
  $box=Find-Ui 'Message' Edit
  $surface=if ($null -eq $box) { $null } else { Find-ComposerSurface $box }
  Assert-ComposerIdentity $box $surface
  # Chat/Council mode controls exist only for sessionId === null in Composer.
  $chat=Find-ScopedComposerControl $surface 'Chat' ([System.Windows.Automation.ControlType]::Button)
  if ($null -eq $chat -or -not $chat.Current.IsEnabled -or
      $chat.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -ne [System.Windows.Automation.ToggleState]::On) { throw 'No positive single-agent unpersisted draft proof' }
  if (-not $box.Current.IsEnabled -or $box.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -cne $ExpectedText) { throw 'Editor content or availability changed' }
  return @{ Editor=$box; Surface=$surface }
}
function Assert-CurrentComposerSelection([string]$ExpectedText) {
  # No waits or actions: re-read exact identity and selection at invocation time.
  $fresh=Assert-FreshComposer $ExpectedText
  $trigger=Find-ScopedComposerControl $fresh.Surface 'Choose model' ([System.Windows.Automation.ControlType]::Button)
  if ($null -eq $trigger -or $trigger.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Current.ExpandCollapseState -ne [System.Windows.Automation.ExpandCollapseState]::Expanded) { throw 'Bound composer picker is not expanded for final selection proof' }
  $search=Find-Ui 'Search models' Edit
  if ($null -eq $search -or $search.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -cne $Model) { throw 'Final exact model search changed' }
  $option=Find-QualifiedModelOption
  if ($null -eq $option -or $option.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -ne [System.Windows.Automation.ToggleState]::On) { throw 'Final exact qualified model selection not proven' }
  $reading=Read-Reasoning
  if ($null -eq $reading -or $reading.Label -cne $Effort) { throw 'Final reasoning value changed' }
}


try {
  if ($AppPath -ne '') {
    if ($Action -notin @('SelectComposer', 'Send', 'ResponseVisible', 'Quit') -or $Model -cnotmatch '^[^: ]+:[^ ]+$' -or $Effort -notin @('Low','Medium','High','Minimal','None','Max')) { throw 'Invalid native composer request' }
    . (Join-Path $PSScriptRoot 'ComposerErrors.ps1')
    . (Join-Path $PSScriptRoot 'ComposerAuthority.ps1')
    if ($Action -eq 'Quit' -or $OwnedFlow -eq '1') {
      . (Join-Path $PSScriptRoot 'ComposerOwnership.ps1')
      Confirm-ComposerOwnership $OwnedJob $LaunchOwner $LaunchOwnerBirth $AppPid $AppStartedAt $BrowserPid $BrowserStartedAt $PID
    }
    Assert-ComposerTarget
    function Find-Ui([string]$Name, [string]$Type = '', [switch]$Like) {
      Assert-ComposerTarget
      $controls = @(Get-Ui | Where-Object {
        $c=$_.Current; $t=$c.ControlType.ProgrammaticName -replace 'ControlType[.]',''
        $named=if ($Like) { $c.Name -like $Name } else { $c.Name -ceq $Name }
        $named -and ($Type -eq '' -or $t -eq $Type) -and -not $c.IsOffscreen
      })
      if ($controls.Count -gt 1) { throw "Ambiguous control: $Name" }
      if ($controls.Count -eq 1) { return $controls[0] }
      return $null
    }
    function Click-Ui([string]$Name, [string]$Type = '', [switch]$Like) {
      $e=Wait-Ui $Name $Type -Like:$Like
      if (-not $e.Current.IsEnabled) { throw "Disabled control: $Name" }
      $e.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
    function Set-Ui([string]$Name, [string]$Text, [string]$Type = 'Edit') {
      (Wait-Ui $Name $Type).GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Text)
    }
  } else {
    if ($Action -in @('SelectComposer','ResponseVisible')) { throw 'Explicit test process identity required' }
    Use-App $AppPid
  }
  switch ($Action) {
    "SelectComposer" {
      Assert-NoComposerHazards
      if ($null -ne (Find-Ui 'Message' Edit)) {
        if ($OwnedFlow -cne '1') { throw 'Start without an existing composer; an empty chat/draft is not freshness proof' }
        # Only the owned fresh-profile flow may leave its untouched landing draft.
        $null=Assert-FreshComposer
        $home=Wait-ComposerControl @('Home') @('Button','Hyperlink')
        $home.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        $until=(Get-Date).AddSeconds(20)
        while ($null -ne (Find-Ui 'Message' Edit) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 100 }
        if ($null -ne (Find-Ui 'Message' Edit)) { throw 'STALE: Home did not leave the landing draft' }
      }
      Open-ComposerNewSession
      $null=Wait-Ui 'Message' Edit
      $fresh=Assert-FreshComposer
      $script:DraftSurface=$fresh.Surface.GetRuntimeId() -join ','
      $script:DraftEditor=$fresh.Editor.GetRuntimeId() -join ','
      Assert-EmptyComposer
      Set-ComposerPicker $true
      Select-ComposerChip @('agha','agha Default')
      Select-ComposerChip @('All')
      Set-Ui 'Search models' $Model
      $end=(Get-Date).AddSeconds(20); $row=$null
      while ((Get-Date) -lt $end -and $null -eq $row) {
        $row=Find-QualifiedModelOption
        if ($null -eq $row) { Start-Sleep -Milliseconds 200 }
      }
      if ($null -eq $row) { throw 'STALE: no enabled option exposes the exact qualified model identity' }
      $row.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
      Assert-ComposerSelection -ModelOnly
      Set-ComposerPicker $true
      $null=Wait-Ui 'Reasoning level' Slider
      $reading=Read-Reasoning
      if ($reading.Label -cne $Effort) {
        if ($reading.ReadOnly) { throw 'Reasoning slider is read-only' }
        for ($i=0; $i -le $reading.Maximum; $i++) {
          Assert-ComposerTarget
          $reading.Slider.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern).SetValue($i)
          $end=(Get-Date).AddSeconds(3)
          do {
            Start-Sleep -Milliseconds 200
            $reading=Read-Reasoning
          } while ((Get-Date) -lt $end -and $reading.Index -ne $i)
          if ($reading.Index -ne $i) { throw 'STALE: reasoning range did not accept the requested step' }
          if ($reading.Label -ceq $Effort) { break }
        }
      }
      Assert-ComposerSelection
      $null=Assert-FreshComposer
      Assert-EmptyComposer
      'COMPOSER_DRAFT ' + (@{ Surface=$DraftSurface; Editor=$DraftEditor } | ConvertTo-Json -Compress)
    }
    "ResponseVisible" {
      if ($Prompt -eq '' -or $Prompt.Contains($Text)) { throw 'Independent prompt/answer correlation required' }
      # The caller already proved one fresh completed assistant turn in SQLite.
      # The prompt may be offscreen or split; only its independently verified
      # nonce answer must be visible inside this verified chat panel.
      $end=(Get-Date).AddSeconds(20); $stable=0; $previous=''
      while ((Get-Date) -lt $end) {
        $editor=Find-Ui 'Message' Edit
        $panel=if ($null -eq $editor) { $null } else { Find-ComposerSurface $editor }
        $answers=@()
        if ($null -ne $panel -and $panel.Current.Name -ceq 'Chat panel') {
          $texts=@($panel.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Text -and -not $_.Current.IsOffscreen })
          $answers=@($texts | Where-Object { $_.Current.Name -ceq $Text })
        }
        if ($answers.Count -gt 1) { throw 'Ambiguous correlated assistant text' }
        if ($answers.Count -eq 1) {
          $id=$panel.GetRuntimeId() -join ','
          $stable=if ($id -ceq $previous) { $stable+1 } else { 1 }
          if ($stable -ge 2) { break }
          $previous=$id
        } else { $stable=0 }
        Start-Sleep -Milliseconds 200
      }
      if ($stable -lt 2) { throw 'STALE: exact correlated assistant output not uniquely visible in the verified chat panel' }
    }
    "NewChat" {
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
      Set-Ui "Message" $Text; Start-Sleep 0.5; Click-Ui "Send" Button
    }
    "Send" {
      if ($AppPath -eq '') {
        Wait-Ui "Message" Edit | Out-Null; Set-Ui "Message" $Text; Start-Sleep 0.5
        Click-Ui "Send" Button
      } else {
        if ($Text -eq '' -or $DraftSurface -cnotmatch '^-?[0-9]+(,-?[0-9]+){1,31}$' -or
            $DraftEditor -cnotmatch '^-?[0-9]+(,-?[0-9]+){1,31}$') { throw 'Retained fresh draft identity and nonempty prompt required' }
        $null=Assert-FreshComposer
        Assert-ComposerSelection
        $fresh=Assert-FreshComposer
        # First write only after positively proving the same unpersisted draft.
        $fresh.Editor.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Text)
        $end=(Get-Date).AddSeconds(20); $sent=$false
        while ((Get-Date) -lt $end) {
          Assert-ComposerSelection -KeepOpen
          $fresh=Assert-FreshComposer $Text
          $send=Find-ScopedComposerControl $fresh.Surface 'Send' ([System.Windows.Automation.ControlType]::Button)
          if ($null -ne $send -and $send.Current.IsEnabled) {
            $sendId=$send.GetRuntimeId() -join ','
            if ($sendId -cnotmatch '^-?[0-9]+(,-?[0-9]+){1,31}$') { throw 'Bound Send control has no valid runtime identity' }
            # All waits precede these final reads. Never invoke a window-wide
            # lookup or a retained button from another/replaced composer.
            $script:FinalAuthorization=Request-ComposerAuthorization
            Assert-CurrentComposerSelection $Text
            $fresh=Assert-FreshComposer $Text
            $send=Find-ScopedComposerControl $fresh.Surface 'Send' ([System.Windows.Automation.ControlType]::Button)
            if ($null -eq $send -or -not $send.Current.IsEnabled) { throw 'Bound Send control unavailable before invocation' }
            $finalSendId=$send.GetRuntimeId() -join ','
            if ($finalSendId -cnotmatch '^-?[0-9]+(,-?[0-9]+){1,31}$' -or $finalSendId -cne $sendId) { throw 'Bound Send control changed before invocation' }
            Invoke-ComposerAuthorized $script:FinalAuthorization {
              $send.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            }
            $sent=$true
            break
          }
          Start-Sleep -Milliseconds 200
        }
        if (-not $sent) { throw 'STALE: no enabled unique Send within the bound fresh draft' }
      }
    }
    "Quit" {
      if ($AppPath -eq '') { throw 'Explicit test process identity required for Quit' }
      Assert-ComposerTarget
      $exiting=[Diagnostics.Process]::GetProcessById($AppPid); $null=$exiting.Handle
      try {
        $menu=Wait-ComposerControl @('Application menu') @('Button')
        $menu.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
        $quit=Wait-ComposerControl @('Quit Agent Harness') @('MenuItem')
        Assert-ComposerTarget
        $quit.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        $until=(Get-Date).AddSeconds(35)
        while (-not $exiting.WaitForExit(0) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 100 }
        if (-not $exiting.HasExited -or $exiting.ExitCode -ne 0) { throw 'STALE: identified app did not exit cleanly after Quit' }
      } finally { $exiting.Dispose() }
    }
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


