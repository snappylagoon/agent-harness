# Request/reply authority: every grant belongs to one live observer and one fresh probe.
function Assert-ComposerGrant($Request, $Grant, [long]$Elapsed) {
  if ($Elapsed -lt 0 -or $Elapsed -gt 1000 -or $null -eq $Grant -or $Grant.allowed -isnot [bool] -or -not $Grant.allowed -or
      $Grant.run -cne $Request.run -or $Grant.nonce -cne $Request.nonce -or $Grant.target -cne $Request.target -or
      [string]$Grant.pid -cne $ObserverPid -or [string]$Grant.birth -cne $ObserverStartedAt) { throw 'Observer authorization stale, denied or mismatched' }
}
function Request-ComposerAuthorization {
  if ($ObserverPipe -cnotmatch '^agha-composer-[a-f0-9]{32}$' -or $ObserverRun -cnotmatch '^[a-f0-9]{32}$' -or
      $ObserverPid -cnotmatch '^[1-9][0-9]{0,9}$' -or $ObserverStartedAt -cnotmatch '^[1-9][0-9]{9,19}$') { throw 'Observer identity required' }
  $watch=[Diagnostics.Stopwatch]::StartNew()
  $process=[Diagnostics.Process]::GetProcessById([int]$ObserverPid)
  $pipe=[IO.Pipes.NamedPipeClientStream]::new('.', $ObserverPipe, [IO.Pipes.PipeDirection]::InOut, [IO.Pipes.PipeOptions]::Asynchronous)
  try {
    $null=$process.Handle
    if ($process.HasExited -or $process.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $ObserverStartedAt -or
        $process.MainModule.FileName -ine (Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe')) { throw 'Observer process changed' }
    $pipe.Connect(1000)
    [uint32]$server=0
    if (-not [ComposerErrorProbe]::GetNamedPipeServerProcessId($pipe.SafePipeHandle.DangerousGetHandle(),[ref]$server) -or
        $server -ne [uint32]$ObserverPid) { throw 'Observer pipe belongs to another process' }
    $request=@{ run=$ObserverRun; nonce=[Guid]::NewGuid().ToString('N'); target=(@($AppPid,$AppStartedAt,$WindowHandle,$BrowserPid,$BrowserStartedAt) -join '/') }
    $reader=[IO.StreamReader]::new($pipe,[Text.UTF8Encoding]::new($false),$false,1024,$true)
    $writer=[IO.StreamWriter]::new($pipe,[Text.UTF8Encoding]::new($false),1024,$true); $writer.AutoFlush=$true
    $writer.WriteLine(($request | ConvertTo-Json -Compress))
    $read=$reader.ReadLineAsync()
    if (-not $read.Wait(1000)) { throw 'STALE: observer authorization unavailable' }
    $line=$read.GetAwaiter().GetResult()
    if (-not $line -or $line.Length -gt 2048) { throw 'Observer reply unavailable or oversized' }
    $grant=$line | ConvertFrom-Json
    Assert-ComposerGrant $request $grant $watch.ElapsedMilliseconds
    if ($process.HasExited) { throw 'Observer exited before authorization' }
    return @{ Request=$request; Grant=$grant; Clock=$watch }
  } finally { $pipe.Dispose(); $process.Dispose() }
}
function Assert-CurrentComposerGrant($Authorization) {
  Assert-ComposerGrant $Authorization.Request $Authorization.Grant $Authorization.Clock.ElapsedMilliseconds
  $process=[Diagnostics.Process]::GetProcessById([int]$ObserverPid)
  try {
    if ($process.HasExited -or $process.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -cne $ObserverStartedAt) { throw 'Observer exited or was replaced before action' }
  } finally { $process.Dispose() }
}
function Invoke-ComposerAuthorized($Authorization, [scriptblock]$Invoke) {
  Assert-CurrentComposerGrant $Authorization
  & $Invoke
}
