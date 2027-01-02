param([int]$AppPid, [string]$AppPath, [string]$AppStartedAt, [string]$WindowHandle, [int]$BrowserPid, [string]$BrowserStartedAt, [int]$ParentId, [string]$ObserverPipe, [string]$ObserverRun)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'ComposerErrors.ps1')
$owner=$null; $app=$null; $browser=$null; $pipe=$null; $reader=$null; $writer=$null
try {
  if ($ObserverPipe -cnotmatch '^agha-composer-[a-f0-9]{32}$' -or $ObserverRun -cnotmatch '^[a-f0-9]{32}$') { throw 'authority_identity' }
  $observerBirth=[Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().ToFileTimeUtc().ToString()
  $target=@($AppPid,$AppStartedAt,$WindowHandle,$BrowserPid,$BrowserStartedAt) -join '/'
  function New-AuthorityPipe {
    [IO.Pipes.NamedPipeServerStream]::new($ObserverPipe,[IO.Pipes.PipeDirection]::InOut,1,[IO.Pipes.PipeTransmissionMode]::Byte,[IO.Pipes.PipeOptions]::Asynchronous)
  }
  $pipe=New-AuthorityPipe; $connection=$pipe.WaitForConnectionAsync(); $request=$null; $requestAt=0
  $owner=[Diagnostics.Process]::GetProcessById($ParentId); $null=$owner.Handle
  $app=[Diagnostics.Process]::GetProcessById($AppPid); $null=$app.Handle
  $browser=[Diagnostics.Process]::GetProcessById($BrowserPid); $null=$browser.Handle
  $window=[IntPtr]::new([long]$WindowHandle)
  if ($window -eq [IntPtr]::Zero -or $app.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $AppStartedAt -or
      $app.MainModule.FileName -ine $AppPath -or $browser.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $BrowserStartedAt) { throw 'identity' }
  $root=[System.Windows.Automation.AutomationElement]::FromHandle($window)
  $rootId=$root.GetRuntimeId() -join ','
  if ($rootId -cnotmatch '^-?[0-9]+(,-?[0-9]+){1,31}$') { throw 'identity' }
  $control=[IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.UTF8Encoding]::new($false))
  $command=$control.ReadLineAsync(); $phase='starting'; $clock=[Diagnostics.Stopwatch]::StartNew(); $lastPulse=0
  while ($clock.ElapsedMilliseconds -lt 540000) {
    if ($owner.HasExited) { throw 'owner_exited' }
    if ($phase -ne 'quitting' -and $command.IsCompleted) {
      if ($phase -ne 'watching' -or $command.GetAwaiter().GetResult() -cne 'QUIT') { throw 'control' }
      $phase='quitting'
    }
    if ($app.HasExited) {
      if ($phase -ne 'quitting' -or $app.ExitCode -ne 0) { throw 'unexpected_exit' }
      [Console]::Out.WriteLine('COMPOSER_MONITOR exited'); exit 0
    }
    $app.Refresh()
    if ($phase -eq 'quitting' -and -not [ComposerErrorProbe]::WindowExists($window)) { Start-Sleep -Milliseconds 100; continue }
    if (($browser.HasExited -and $phase -ne 'quitting') -or $app.MainWindowHandle -ne $window) { throw 'identity' }
    $current=[System.Windows.Automation.AutomationElement]::FromHandle($window)
    if ($current.Current.ProcessId -ne $AppPid -or ($current.GetRuntimeId() -join ',') -cne $rootId) { throw 'identity' }
    # Read a pending request first; the probe below must be newer than that request.
    $grantRequest=$null
    if ($phase -eq 'watching' -and $connection.IsCompleted) {
      $connection.GetAwaiter().GetResult()
      if ($null -eq $request) {
        $reader=[IO.StreamReader]::new($pipe,[Text.UTF8Encoding]::new($false),$false,1024,$true)
        $writer=[IO.StreamWriter]::new($pipe,[Text.UTF8Encoding]::new($false),1024,$true); $writer.AutoFlush=$true
        $request=$reader.ReadLineAsync(); $requestAt=$clock.ElapsedMilliseconds
      }
      if ($clock.ElapsedMilliseconds-$requestAt -gt 1000) { throw 'authority_stale' }
      if ($request.IsCompleted) {
        $line=$request.GetAwaiter().GetResult()
        if (-not $line -or $line.Length -gt 2048) { throw 'authority_request' }
        $grantRequest=$line | ConvertFrom-Json
        if ($grantRequest.run -cne $ObserverRun -or $grantRequest.target -cne $target -or
            $grantRequest.nonce -cnotmatch '^[a-f0-9]{32}$') { throw 'authority_mismatch' }
      }
    }
    $fault=[ComposerErrorProbe]::Read($current)
    if ($fault -ne '') { throw $fault }
    if ($phase -eq 'starting') {
      [Console]::Out.WriteLine('COMPOSER_MONITOR ready '+(@{run=$ObserverRun; birth=$observerBirth} | ConvertTo-Json -Compress)); $phase='watching'
    }
    if ($null -ne $grantRequest) {
      if ($owner.HasExited -or $app.HasExited -or $browser.HasExited -or $phase -ne 'watching' -or
          $clock.ElapsedMilliseconds-$requestAt -gt 1000) { throw 'authority_stale' }
      $writer.WriteLine((@{allowed=$true; run=$ObserverRun; nonce=$grantRequest.nonce; target=$target; pid=$PID; birth=$observerBirth} | ConvertTo-Json -Compress))
      $reader.Dispose(); $writer.Dispose(); $pipe.Dispose(); $reader=$null; $writer=$null
      $pipe=New-AuthorityPipe; $connection=$pipe.WaitForConnectionAsync(); $request=$null
    }
    if ($clock.ElapsedMilliseconds-$lastPulse -ge 1000) { [Console]::Out.WriteLine('COMPOSER_MONITOR pulse'); $lastPulse=$clock.ElapsedMilliseconds }
    Start-Sleep -Milliseconds 100
  }
  throw 'deadline'
} catch { [Console]::Out.WriteLine('COMPOSER_MONITOR failed'); exit 125 }
finally { foreach ($stream in @($reader,$writer,$pipe)) { if ($stream) { $stream.Dispose() } }; foreach ($process in @($owner,$app,$browser)) { if ($process) { $process.Dispose() } } }
