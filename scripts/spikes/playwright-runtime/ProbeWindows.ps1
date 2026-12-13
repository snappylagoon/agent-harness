param([ValidateSet('node', 'browser', 'deadline', 'cancel')][string]$Mode = 'browser')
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
  try {
    if (mode === 'deadline' || mode === 'cancel') {
      const child = require('node:child_process').spawn(process.execPath, ['-e', 'while(true){}'], { stdio: 'ignore' });
      progress('nested child spawned ' + child.pid);
      while (true) {}
    }
    if (mode === 'node') {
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
    progress('browser launch requested');
    browser = await require('playwright').chromium.launch({ headless: true, chromiumSandbox: true, timeout: 10000 });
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
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
'@
Set-Content -LiteralPath (Join-Path $fixtureRoot 'probe.cjs') -Value $probeSource -Encoding UTF8
Set-Content -LiteralPath (Join-Path $fixtureRoot 'mode.txt') -Value $Mode -Encoding ASCII
$phaseLog = Join-Path $scratchRoot 'phase.log'
if (Test-Path -LiteralPath $phaseLog) { Remove-Item -LiteralPath $phaseLog }
Add-Type -Path (Join-Path $PSScriptRoot 'AppContainer.cs')
$created = $false
try {
    $sid = [PlaywrightAppContainerProbe]::Create($profileName)
    $created = $true
    Write-Output ('AppContainer profile created: ' + $profileName)
    & icacls.exe $fixtureRoot /grant ('*' + $sid + ':(OI)(CI)(RX)') /T /Q
    if ($LASTEXITCODE -ne 0) { throw 'Task bundle ACL grant failed' }
    & icacls.exe $scratchRoot /grant ('*' + $sid + ':(OI)(CI)(M)') /T /Q
    if ($LASTEXITCODE -ne 0) { throw 'Task scratch ACL grant failed' }
    & icacls.exe $scratchRoot /setintegritylevel '(OI)(CI)L' /T /Q
    if ($LASTEXITCODE -ne 0) { throw 'Task scratch integrity label failed' }
    $deadlineMs = if ($Mode -eq 'deadline') { 1500 } else { 15000 }
    try {
        Write-Output ([PlaywrightAppContainerProbe]::Launch((Join-Path $fixtureRoot 'node.exe'), (Join-Path $fixtureRoot 'probe.cjs'), $fixtureRoot, $scratchRoot, $profileName, $deadlineMs, $cancelPath))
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
        if ($Mode -eq 'node' -and $receipt.loopback_connect -eq 'ALLOWED') { throw 'Synthetic loopback containment failed' }
        if ($Mode -eq 'browser' -and $receipt.browser_assertion -ne 'passed') { throw 'Pinned browser did not complete its isolated assertion; S0 remains gated' }
    } else { throw 'Node did not produce its synthetic proof receipt' }
} finally {
    if (Test-Path -LiteralPath (Join-Path $scratchRoot 'native-output.log')) { Get-Content -LiteralPath (Join-Path $scratchRoot 'native-output.log') -Tail 30 }
    if (Test-Path -LiteralPath $phaseLog) { Get-Content -LiteralPath $phaseLog -Tail 12 }
    if (Test-Path -LiteralPath (Join-Path $scratchRoot 'cleanup-proof.json')) { Get-Content -LiteralPath (Join-Path $scratchRoot 'cleanup-proof.json') }
    if ($created) {
        & icacls.exe $fixtureRoot /remove:g ('*' + $sid) /T /Q
        if ($LASTEXITCODE -ne 0) { Write-Output 'CLEANUP DEBT: task ACL removal failed' }
        [PlaywrightAppContainerProbe]::Remove($profileName)
        Write-Output 'AppContainer profile removed; owned job terminated'
    }
    Remove-Item -LiteralPath $canaryPath -ErrorAction SilentlyContinue
    $outsideWrite = Join-Path $repoRoot '.tmp/playwright-runtime-outside-write.txt'
    if (Test-Path -LiteralPath $outsideWrite) { Remove-Item -LiteralPath $outsideWrite }
}
