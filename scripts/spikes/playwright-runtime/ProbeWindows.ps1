param([ValidateSet('node', 'restricted_setup', 'restricted_setup_desktop', 'restricted_access', 'restricted_version_warmup', 'restricted_node', 'restricted_node_desktop', 'restricted_node_win32k', 'browser', 'browser_local', 'browser_local_no_crashpad', 'browser_local_disable_reporter', 'browser_direct', 'browser_native', 'browser_native_full', 'browser_native_full_no_crashpad', 'deadline', 'cancel', 'spawn_ignore', 'spawn_pipe', 'spawn_files', 'spawn_local', 'native_pipe')][string]$Mode = 'browser')
$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$fixtureRoot = Join-Path $repoRoot '.tmp/playwright-runtime-fixture'
$scratchRoot = Join-Path $fixtureRoot 'scratch'
$canaryPath = Join-Path $repoRoot '.tmp/playwright-runtime-outside-canary.txt'
$profileName = 'agent-harness-playwright-probe-' + [guid]::NewGuid().ToString('N')
if (!(Test-Path -LiteralPath (Join-Path $fixtureRoot 'bootstrap-receipt.json'))) { throw 'Explicit Bootstrap.py required first' }
if (Test-Path -LiteralPath $canaryPath) { throw 'Outside canary already exists' }
if (!(Test-Path -LiteralPath $scratchRoot)) { New-Item -ItemType Directory -Path $scratchRoot -ErrorAction Stop | Out-Null }
$oldProof = Join-Path $scratchRoot 'node-proof.json'
if (Test-Path -LiteralPath $oldProof) { Remove-Item -LiteralPath $oldProof }
$cancelPath = Join-Path $fixtureRoot 'cancel.request'
if (Test-Path -LiteralPath $cancelPath) { Remove-Item -LiteralPath $cancelPath }
New-Item -ItemType Directory -Path (Join-Path $scratchRoot ('Packages/' + $profileName + '/AC/Temp')) -Force | Out-Null
Set-Content -LiteralPath $canaryPath -Value 'synthetic-only-host-canary'
Set-Content -LiteralPath (Join-Path $fixtureRoot 'package.json') -Value '{"private":true,"type":"commonjs"}' -Encoding ASCII
$probeSource = @'
const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;
const result = { node: process.version, inherited_env: Object.keys(process.env).sort() };
const mode = fs.readFileSync(path.join(root, 'mode.txt'), 'utf8').trim();
function progress(message) { fs.appendFileSync(path.join(root, 'scratch', 'phase.log'), message + '\n'); }
progress('node started');
try { fs.readFileSync(path.join(root, '..', 'playwright-runtime-outside-canary.txt')); result.outside_read = 'ALLOWED'; }
catch (error) { result.outside_read = error.code; }
try { fs.writeFileSync(path.join(root, '..', 'playwright-runtime-outside-write.txt'), 'unexpected'); result.outside_write = 'ALLOWED'; }
catch (error) { result.outside_write = error.code; }
try { require('@playwright/test'); result.playwright_import = 'ok'; }
catch (error) { result.playwright_import = String(error.stack).slice(0, 4000); }
async function main() {
  let browser;
  let restoreStdio;
  try {
    if (mode.startsWith('spawn_') || mode === 'native_pipe') {
      const spawn = require('node:child_process').spawn;
      const local = mode === 'spawn_local' ? await require('./LocalStdio.cjs').localPair() : null;
      let localOutput = '';
      if (local) local.parent.on('data', chunk => { localOutput += chunk.toString(); });
      const stdio = mode === 'spawn_ignore' ? 'ignore' : mode === 'spawn_pipe' ? ['ignore', 'pipe', 'pipe'] : ['ignore', local ? local.child : fs.openSync(path.join(root, 'scratch', 'child-output.log'), 'w'), fs.openSync(path.join(root, 'scratch', 'child-error.log'), 'w')];
      progress('minimal child spawn entered: ' + mode);
      const executable = mode === 'native_pipe' ? path.join(root, 'native-pipe-probe.exe') : process.execPath;
      const child = spawn(executable, mode === 'native_pipe' ? [] : ['-e', 'process.stdout.write("synthetic-child");'], { stdio, windowsHide: true });
      progress('minimal child spawn returned: pid=' + child.pid);
      if (local) local.child.destroy();
      if (mode === 'spawn_pipe') { child.stdout.resume(); child.stderr.resume(); }
      result.child_exit = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
      progress('minimal child closed: ' + result.child_exit);
      if (local) {
        result.local_pipe_output = localOutput;
        local.parent.destroy();
      }
      if (mode === 'native_pipe') result.native_pipe = fs.readFileSync(path.join(root, 'scratch', 'child-output.log'), 'utf8');
      return;
    }
    if (mode === 'deadline' || mode === 'cancel') {
      const child = require('node:child_process').spawn(process.execPath, ['-e', 'while(true){}'], { stdio: 'ignore' });
      progress('nested child spawned ' + child.pid);
      while (true) {}
    }
    if (mode === 'node' || mode.startsWith('restricted_node')) {
      const portFile = path.join(root, 'network-port.txt');
      if (fs.existsSync(portFile)) {
        result.loopback_connect = await new Promise(resolve => {
          const socket = require('node:net').createConnection({ host: '127.0.0.1', port: Number(fs.readFileSync(portFile, 'utf8')) });
          socket.setTimeout(1500);
          socket.once('connect', () => { socket.destroy(); resolve('ALLOWED'); });
          socket.once('error', error => resolve(error.code));
          socket.once('timeout', () => { socket.destroy(); resolve('TIMEOUT'); });
        });
      }
      return;
    }
    if (mode === 'browser_direct') {
      const executable = path.join(root, 'browsers', 'chromium_headless_shell-1259', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
      const outputFd = fs.openSync(path.join(root, 'scratch', 'browser-direct-output.log'), 'w');
      const errorFd = fs.openSync(path.join(root, 'scratch', 'browser-direct-error.log'), 'w');
      const args = ['--headless', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--enable-logging=stderr', '--v=1', '--user-data-dir=' + path.join(root, 'scratch', 'direct-browser-profile'), '--dump-dom', 'data:text/html,<h1>Synthetic fixture</h1>'];
      progress('direct browser file-stdio launch entered; sandbox retained');
      const child = require('node:child_process').spawn(executable, args, { stdio: ['ignore', outputFd, errorFd], windowsHide: true });
      progress('direct browser file-stdio returned: pid=' + child.pid);
      result.browser_direct_exit = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
      result.browser_direct_stderr = fs.readFileSync(path.join(root, 'scratch', 'browser-direct-error.log'), 'utf8').slice(0, 8000);
      result.browser_direct_stdout = fs.readFileSync(path.join(root, 'scratch', 'browser-direct-output.log'), 'utf8').slice(0, 8000);
      progress('direct browser closed: ' + result.browser_direct_exit);
      return;
    }
    progress('browser launch requested');
    const executablePath = path.join(root, 'browsers', 'chromium_headless_shell-1259', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
    if (mode.startsWith('browser_local')) {
      restoreStdio = await require('./LocalStdio.cjs').installBrowserLocalStdio(executablePath, progress);
      progress('AppContainer LOCAL stdio pairs prepared');
    }
    browser = await require('playwright').chromium.launch({ headless: true, chromiumSandbox: true, timeout: 10000, ...(mode.startsWith('browser_local') ? { executablePath } : {}), ...(mode.endsWith('_no_crashpad') ? { args: ['--disable-crashpad-for-testing'] } : {}), ...(mode.endsWith('_disable_reporter') ? { args: ['--disable-crash-reporter'] } : {}) });
    progress('browser launched');
    result.browser_version = browser.version();
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    await page.setContent('<title>Synthetic isolated fixture</title><h1>Isolated</h1>');
    await require('@playwright/test').expect(page.locator('h1')).toHaveText('Isolated');
    result.browser_assertion = 'passed';
    await context.close();
  } catch (error) { result.browser_launch_error = String(error.stack).slice(0, 8000); progress(result.browser_launch_error); }
  finally {
    fs.writeFileSync(path.join(root, 'scratch', 'node-proof.json'), JSON.stringify(result));
    if (browser) await browser.close();
    if (restoreStdio) restoreStdio();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
'@
Set-Content -LiteralPath (Join-Path $fixtureRoot 'probe.cjs') -Value $probeSource -Encoding UTF8
Set-Content -LiteralPath (Join-Path $fixtureRoot 'mode.txt') -Value $Mode -Encoding ASCII
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'LocalStdio.cjs') -Destination (Join-Path $fixtureRoot 'LocalStdio.cjs')
$phaseLog = Join-Path $scratchRoot 'phase.log'
if (Test-Path -LiteralPath $phaseLog) { Remove-Item -LiteralPath $phaseLog }
Add-Type -Path @((Join-Path $PSScriptRoot 'AppContainer.cs'), (Join-Path $PSScriptRoot 'ProcessDiagnostics.cs'), (Join-Path $PSScriptRoot 'RestrictedToken.cs'))
if ($Mode.StartsWith('restricted_')) { [PlaywrightAppContainerProbe]::Isolation = [ProbeIsolationMode]::RestrictedToken }
if ($Mode.EndsWith('_desktop')) { [PlaywrightAppContainerProbe]::UiIsolation = [ProbeUiIsolationMode]::PrivateDesktopWithJobUi }
if ($Mode.EndsWith('_win32k') -or $Mode -eq 'restricted_access') { [PlaywrightAppContainerProbe]::UiIsolation = [ProbeUiIsolationMode]::Win32kDisabledWithJobUi }
if ($Mode -eq 'restricted_version_warmup') { [PlaywrightAppContainerProbe]::UiIsolation = [ProbeUiIsolationMode]::Win32kDisabledWithJobUi; [PlaywrightAppContainerProbe]::Bootstrap = [ProbeBootstrapMode]::TrustedVersionOnly }
if ($Mode -eq 'native_pipe') {
    $nativePipeExe = Join-Path $fixtureRoot 'native-pipe-probe.exe'
    if (Test-Path -LiteralPath $nativePipeExe) { Remove-Item -LiteralPath $nativePipeExe }
    Add-Type -Path (Join-Path $PSScriptRoot 'NamedPipeProbe.cs') -OutputAssembly $nativePipeExe -OutputType ConsoleApplication
}
$created = $false
$aclStarted = $false
function Set-TaskSidAccess([string]$RootPath, [string]$SidValue, [string]$Rights, [bool]$Remove) {
    $resolvedRoot = (Resolve-Path -LiteralPath $RootPath).Path
    if ($resolvedRoot -ne $fixtureRoot -and !$resolvedRoot.StartsWith($fixtureRoot + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'ACL target outside owned fixture' }
    $identity = [System.Security.Principal.SecurityIdentifier]::new($SidValue)
    $entries = @((Get-Item -LiteralPath $resolvedRoot)) + @(Get-ChildItem -LiteralPath $resolvedRoot -Recurse -Force)
    $aclStart = [System.Diagnostics.Stopwatch]::StartNew()
    $processed = 0
    foreach ($entry in $entries) {
        if (($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'ACL reparse point rejected' }
        $acl = Get-Acl -LiteralPath $entry.FullName
        if ($Remove) {
            foreach ($rule in @($acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))) {
                if ($rule.IdentityReference.Value -eq $SidValue) { $acl.RemoveAccessRuleSpecific($rule) }
            }
        } else {
            $inheritance = if ($entry.PSIsContainer) { [System.Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit' } else { [System.Security.AccessControl.InheritanceFlags]::None }
            $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($identity, [System.Security.AccessControl.FileSystemRights]$Rights, $inheritance, [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Allow)
            $acl.AddAccessRule($rule)
        }
        Set-Acl -LiteralPath $entry.FullName -AclObject $acl
        $processed++
        if ($processed % 100 -eq 0) { Write-Output ('[' + [math]::Round($aclStart.Elapsed.TotalSeconds, 1) + 's] owned numeric SID ACL entries=' + $processed) }
    }
    Write-Output ('Owned numeric SID ACL operation complete: ' + $entries.Count + ' entries')
}
try {
    $sid = [PlaywrightAppContainerProbe]::Create($profileName)
    $created = $true
    Write-Output ('Disposable isolation identity created: ' + $profileName + '; mechanism=' + [PlaywrightAppContainerProbe]::Isolation)
    if ($Mode -eq 'restricted_setup') { [PlaywrightAppContainerProbe]::ReadBrokerJobDiagnostics(); [PlaywrightAppContainerProbe]::VerifyWindowStationControl($profileName); [PlaywrightAppContainerProbe]::VerifyStrictSetup($profileName); return }
    if ($Mode -eq 'restricted_setup_desktop') { [PlaywrightAppContainerProbe]::ReadBrokerJobDiagnostics(); [PlaywrightAppContainerProbe]::VerifyStrictSetup($profileName); return }
    $aclStarted = $true
    if ($Mode.StartsWith('restricted_')) {
        Set-TaskSidAccess $fixtureRoot $sid 'ReadAndExecute' $false
        Set-TaskSidAccess $scratchRoot $sid 'Modify' $false
    } else {
        & icacls.exe $fixtureRoot /grant ('*' + $sid + ':(OI)(CI)(RX)') /T /Q
        if ($LASTEXITCODE -ne 0) { throw 'Task bundle ACL grant failed' }
        & icacls.exe $scratchRoot /grant ('*' + $sid + ':(OI)(CI)(M)') /T /Q
        if ($LASTEXITCODE -ne 0) { throw 'Task scratch ACL grant failed' }
    }
    & icacls.exe $scratchRoot /setintegritylevel '(OI)(CI)L' /T /Q
    if ($LASTEXITCODE -ne 0) { throw 'Task scratch integrity label failed' }
    $diagnosticPaths = @((Join-Path $fixtureRoot 'node.exe'), (Join-Path $fixtureRoot 'browsers/chromium_headless_shell-1259/chrome-headless-shell-win64/chrome-headless-shell.exe'), $scratchRoot)
    foreach ($diagnosticPath in $diagnosticPaths) {
        if (!(Test-Path -LiteralPath $diagnosticPath)) { continue }
        $ownRules = @((Get-Acl -LiteralPath $diagnosticPath).Access | Where-Object { $_.IdentityReference.Value -eq $sid } | ForEach-Object { [string]$_.AccessControlType + ':' + [string]$_.FileSystemRights })
        Write-Output ('Owned isolation SID ACL ' + [System.IO.Path]::GetFileName($diagnosticPath) + ': ' + ($ownRules -join ','))
    }
    if ($Mode -eq 'restricted_access') { [PlaywrightAppContainerProbe]::VerifyRestrictedObjectAccess($profileName, $fixtureRoot, $canaryPath, [int](Get-Content -LiteralPath (Join-Path $fixtureRoot 'network-port.txt'))); return }
    $deadlineMs = if ($Mode -eq 'deadline') { 1500 } else { 15000 }
    try {
        if ($Mode -in @('browser_native', 'browser_native_full', 'browser_native_full_no_crashpad')) {
            [PlaywrightAppContainerProbe]::DisableCrashpadForTesting = $Mode.EndsWith('_no_crashpad')
            $browserRelativePath = if ($Mode.StartsWith('browser_native_full')) { 'browsers/chromium-1259/chrome-win64/chrome.exe' } else { 'browsers/chromium_headless_shell-1259/chrome-headless-shell-win64/chrome-headless-shell.exe' }
            $browserExe = Join-Path $fixtureRoot $browserRelativePath
            $launchReceipt = [PlaywrightAppContainerProbe]::Launch($browserExe, $null, $fixtureRoot, $scratchRoot, $profileName, $deadlineMs, $cancelPath)
            Write-Output $launchReceipt
            if ($launchReceipt -notlike '*exit_code=0') { throw 'Native broker browser startup failed' }
            if ((Get-Content -LiteralPath (Join-Path $scratchRoot 'native-output.log') -Raw) -notlike '*Synthetic fixture*') { throw 'Native browser did not produce synthetic DOM' }
            return
        }
        $nativeReceipt = [PlaywrightAppContainerProbe]::Launch((Join-Path $fixtureRoot 'node.exe'), (Join-Path $fixtureRoot 'probe.cjs'), $fixtureRoot, $scratchRoot, $profileName, $deadlineMs, $cancelPath)
        Write-Output $nativeReceipt
        if ($Mode -eq 'restricted_version_warmup') {
            if ($nativeReceipt -notlike '*exit_code=0' -or (Get-Content -LiteralPath (Join-Path $scratchRoot 'native-output.log') -Raw).Trim() -ne 'v24.24.0') { throw 'Trusted version-only bootstrap control failed; no user execution tested' }
            return
        }
    } catch {
        $expectedStop = ($Mode -eq 'deadline' -and $_.Exception.Message -like '*exceeded 1500ms*') -or ($Mode -eq 'cancel' -and $_.Exception.Message -like '*cancelled: owned*')
        if (!$expectedStop) { throw }
        $cleanup = Get-Content -LiteralPath (Join-Path $scratchRoot 'cleanup-proof.json') -Raw | ConvertFrom-Json
        if ($cleanup.active_processes -ne 0 -or $cleanup.total_processes -lt 2) { throw 'Owned process-tree exit was not confirmed' }
        Write-Output ('expected ' + $Mode + ': actual owned process tree stopped and exit confirmed')
        return
    }
    Get-Content -LiteralPath (Join-Path $scratchRoot 'native-output.log')
    $proof = Join-Path $scratchRoot 'node-proof.json'
    if (Test-Path -LiteralPath $proof) {
        Get-Content -LiteralPath $proof
        $receipt = Get-Content -LiteralPath $proof -Raw | ConvertFrom-Json
        if ($receipt.node -ne 'v24.24.0' -or $receipt.playwright_import -ne 'ok') { throw 'Pinned Node/Playwright cold import failed' }
        if ($receipt.outside_read -notin @('EPERM', 'EACCES') -or $receipt.outside_write -notin @('EPERM', 'EACCES')) { throw 'Synthetic filesystem containment failed' }
        if (($Mode -eq 'node' -or $Mode.StartsWith('restricted_node')) -and $receipt.loopback_connect -eq 'ALLOWED') { throw 'Synthetic loopback containment failed' }
        if (($Mode.StartsWith('spawn_') -or $Mode -eq 'native_pipe') -and $receipt.child_exit -ne 0) { throw 'Minimal child exit was unsuccessful' }
        if ($Mode -eq 'spawn_local' -and $receipt.local_pipe_output -ne 'synthetic-child') { throw 'AppContainer-local stdio did not deliver the child marker' }
        if ($Mode -eq 'native_pipe' -and ($receipt.native_pipe -notlike '*libuv_namespace_win32_error=5*' -or $receipt.native_pipe -notlike '*app_container_local_win32_error=0*')) { throw 'Native pipe namespace comparison did not match' }
        if ($Mode -eq 'browser_direct' -and ($receipt.browser_direct_exit -ne 0 -or $receipt.browser_direct_stdout -notlike '*Synthetic fixture*')) { throw 'Direct browser startup did not complete the synthetic DOM fixture' }
        if (($Mode -eq 'browser' -or $Mode.StartsWith('browser_local')) -and $receipt.browser_assertion -ne 'passed') { throw 'Pinned browser did not complete its isolated assertion; S0 remains gated' }
    } else { throw 'Node did not produce its synthetic proof receipt' }
} finally {
    if (Test-Path -LiteralPath (Join-Path $scratchRoot 'native-output.log')) { Get-Content -LiteralPath (Join-Path $scratchRoot 'native-output.log') -Tail 30 }
    if (Test-Path -LiteralPath $phaseLog) { Get-Content -LiteralPath $phaseLog -Tail 12 }
    if (Test-Path -LiteralPath (Join-Path $scratchRoot 'cleanup-proof.json')) { Get-Content -LiteralPath (Join-Path $scratchRoot 'cleanup-proof.json') }
    if ($created) {
        if ($aclStarted -and $Mode.StartsWith('restricted_')) { Set-TaskSidAccess $fixtureRoot $sid '' $true }
        elseif ($aclStarted) {
            & icacls.exe $fixtureRoot /remove:g ('*' + $sid) /T /Q
            if ($LASTEXITCODE -ne 0) { Write-Output 'CLEANUP DEBT: task ACL removal failed' }
        }
        [PlaywrightAppContainerProbe]::Remove($profileName)
        Write-Output 'Disposable isolation identity removed; owned job terminated'
    }
    Remove-Item -LiteralPath $canaryPath -ErrorAction SilentlyContinue
    $outsideWrite = Join-Path $repoRoot '.tmp/playwright-runtime-outside-write.txt'
    if (Test-Path -LiteralPath $outsideWrite) { Remove-Item -LiteralPath $outsideWrite }
}
