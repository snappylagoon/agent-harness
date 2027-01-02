# Inert regression fixture. Loads only authorization functions; no UIA or desktop calls.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../../../scripts/browser-live/ComposerAuthority.ps1')
$ObserverPid=[string]$PID
$ObserverStartedAt=[Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().ToFileTimeUtc().ToString()
$request=@{run='run';nonce='once';target='app/birth/window/browser/birth'}
foreach ($case in @('allowed','failure-during-wait','stale-after-wait','wrong-run','wrong-nonce','wrong-target','wrong-observer','wrong-birth','observer-exited-during-wait','observer-replaced','missing-reply')) {
  $ObserverPid=[string]$PID
  $ObserverStartedAt=[Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().ToFileTimeUtc().ToString()
  $reply=@{allowed=$true;run=$request.run;nonce=$request.nonce;target=$request.target;pid=$ObserverPid;birth=$ObserverStartedAt}
  $clock=@{ElapsedMilliseconds=0}
  $authorization=@{Request=$request;Grant=$reply;Clock=$clock}
  # Simulate the pending UI wait completing after the observer's state changed.
  switch ($case) {
    'failure-during-wait' { $reply.allowed=$false }
    'stale-after-wait' { $clock.ElapsedMilliseconds=1001 }
    'wrong-run' { $reply.run='another' }
    'wrong-nonce' { $reply.nonce='replayed' }
    'wrong-target' { $reply.target='other-window' }
    'wrong-observer' { $reply.pid='0' }
    'wrong-birth' { $reply.birth='0' }
    'observer-exited-during-wait' { $ObserverPid='2147483647'; $reply.pid=$ObserverPid }
    'observer-replaced' { $ObserverStartedAt='1'; $reply.birth=$ObserverStartedAt }
    'missing-reply' { $authorization.Grant=$null }
  }
  $script:invoked=0; $refused=$false
  try { Invoke-ComposerAuthorized $authorization { $script:invoked++ } } catch { $refused=$true }
  if ($case -eq 'allowed') {
    if ($refused -or $script:invoked -ne 1) { throw 'valid authorization did not invoke exactly once' }
  } elseif (-not $refused -or $script:invoked -ne 0) { throw "Unauthorized action invoked: $case" }
}
[Console]::Out.WriteLine('authorization regression passed')
