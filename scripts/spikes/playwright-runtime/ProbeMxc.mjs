// Copied into the isolated SDK proof root; never imported by the application.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import koffi from 'koffi';
import { spawn as spawnHost } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { probe, spawn } from '@microsoft/mxc-sdk/v1';

const root = path.dirname(fileURLToPath(import.meta.url));
const bundle = path.join(root, '..', 'playwright-runtime-fixture');
const scratch = path.join(root, 'scratch');
fs.mkdirSync(scratch, { recursive: true });
const startedAt = performance.now();
let phase = 'probe';
const mode = process.argv[2];
const canary = path.join(root, 'outside-canary.txt');
fs.writeFileSync(canary, 'synthetic-only');
const listener = net.createServer(socket => { connections++; socket.destroy(); });
let connections = 0;
await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
const port = listener.address().port;
// Control verifies the task-owned listener is reachable before testing native denial.
await new Promise((resolve, reject) => { const socket = net.connect(port, '127.0.0.1'); socket.once('connect', () => { socket.destroy(); resolve(); }); socket.once('error', reject); });
const baseline = connections;
const kernel = koffi.load('kernel32.dll');
const openProcess = kernel.func('void * __stdcall OpenProcess(uint32, bool, uint32)');
const processTimes = kernel.func('bool __stdcall GetProcessTimes(void *, void *, void *, void *, void *)');
const processImage = kernel.func('bool __stdcall QueryFullProcessImageNameW(void *, uint32, void *, void *)');
const waitHandle = kernel.func('uint32 __stdcall WaitForSingleObject(void *, uint32)');
const closeHandle = kernel.func('bool __stdcall CloseHandle(void *)');
const ownedHandles = [];
function retainIdentity(pid) {
  const handle = openProcess(0x101000, false, pid);
  if (!handle) throw new Error('Cannot retain task process identity');
  ownedHandles.push(handle);
  const creation = Buffer.alloc(8), exit = Buffer.alloc(8), kernelTime = Buffer.alloc(8), userTime = Buffer.alloc(8);
  const image = Buffer.alloc(4096), length = Buffer.alloc(4); length.writeUInt32LE(2048);
  if (!processTimes(handle, creation, exit, kernelTime, userTime) || !processImage(handle, 0, image, length)) throw new Error('Native identity attestation failed');
  if (image.subarray(0, length.readUInt32LE() * 2).toString('utf16le').toLowerCase() !== path.join(bundle, 'node.exe').toLowerCase()) throw new Error('Unexpected task image');
  progress('retained native identity ' + JSON.stringify({ pid, creationFileTime: creation.readBigUInt64LE().toString(), image: 'pinned task node.exe' }));
  return handle;
}
let survivor;
function progress(message) { console.log(`[${((performance.now() - startedAt) / 1000).toFixed(1)}s] ${message}`); }
const heartbeat = setInterval(() => progress(`native MXC phase=${phase}`), 2000);
const request = {
  command: '"' + path.join(bundle, 'node.exe') + '" ' + (mode === 'version' || mode === 'probe' ? '--version' : '--preserve-symlinks --preserve-symlinks-main "' + path.join(bundle, 'mxc-worker.cjs') + '" ' + (mode.startsWith('native') ? 'native' : mode) + ' "' + (mode === 'access' ? canary : scratch) + '" ' + port),
  containerName: 'agent-harness-pw-mxc-' + crypto.randomUUID(),
  workingDirectory: scratch,
  environment: { SystemRoot: process.env.SystemRoot, USERPROFILE: scratch, APPDATA: scratch, LOCALAPPDATA: scratch, TEMP: scratch, TMP: scratch, PLAYWRIGHT_BROWSERS_PATH: path.join(bundle, 'browsers') },
  inheritDefaultEnvironment: false,
  // The omission variant runs only fixed station-create/close calls, never a
  // browser, page or input source. It diagnoses whether this UI deny is causal.
  containment: { type: 'processcontainer', config: { ui: { isolation: 'container', desktopSystemControl: mode === 'native_control_omission', systemSettings: 'none', ime: false } } },
  filesystem: { readonlyPaths: [bundle], readwritePaths: [scratch], clearPolicyOnExit: true },
  network: { egress: { default: 'deny' }, ingress: { default: 'deny', hostLoopback: 'deny' } },
  // GUI syscalls remain inside the native container UI namespace; clipboard,
  // external input and system controls stay denied. Blanket Win32k disable can
  // prevent DLL initialization even for a console executable.
  ui: { disable: false, clipboard: 'none', allowInputInjection: false },
  timeoutMs: mode === 'deadline' ? 2000 : 30000,
};
let child;
let lifecycleIdentities;
try {
  progress('explicit ProcessContainer request probe; no alternative backend or audit mode');
  const capability = probe(request);
  console.log(JSON.stringify(capability, null, 2));
  fs.writeFileSync(path.join(root, 'capability-receipt.json'), JSON.stringify(capability, null, 2));
  if (capability.tier !== 'base-container' || capability.needsDaclAugmentation || capability.error || capability.warnings.length) {
    throw new Error('Required native BaseContainer policy is unavailable or degraded; launch refused');
  }
  if (['version', 'browser', 'browser_full', 'native', 'native_control_omission', 'access', 'cancel', 'deadline'].includes(mode)) {
    phase = 'starting';
    child = await spawn(request, { telemetry: { enabled: false } });
    if (['cancel', 'deadline'].includes(mode)) {
      survivor = spawnHost(path.join(bundle, 'node.exe'), ['-e', 'setInterval(()=>{},1000)'], { env: request.environment, stdio: 'ignore', windowsHide: true });
      retainIdentity(survivor.pid);
    }
    phase = 'running';
    progress('native owned process id=' + child.id);
    let stdout = '', stderr = '';
    const read = (stream, channel) => new Promise((resolve, reject) => {
      if (!stream) { reject(new Error('Missing native stdio')); return; }
      stream.on('data', chunk => {
        try {
        if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) + chunk.length > 65536) { child.kill(); reject(new Error('Proof output ceiling')); return; }
        if (channel === 'stdout') stdout += chunk.toString(); else stderr += chunk.toString();
        progress(channel + ': ' + chunk.toString().slice(0, 12000).trim());
        const ready = stdout.match(/OWNED_ROOT_AND_CHILD_READY=(\{[^\n]+\})/);
        if (ready && !lifecycleIdentities) {
          const ids = JSON.parse(ready[1]);
          if (ids.root !== child.id || ids.root === ids.child) throw new Error('Incorrect native root identity');
          lifecycleIdentities = [retainIdentity(ids.root), retainIdentity(ids.child)];
          if (mode === 'cancel') child.kill();
        }
        } catch (error) { child.kill(); reject(error); }
      });
      stream.once('end', resolve);
      stream.once('error', reject);
    });
    const streams = [read(child.standardOutput, 'stdout'), read(child.standardError, 'stderr')];
    const result = await child.wait();
    await Promise.all(streams);
    console.log(JSON.stringify({ result, stdout, stderr, metadata: child.outputMetadata, warnings: child.warnings }));
    const expected = mode.startsWith('browser') ? stdout.includes('ASSERTION_PASSED=owned_native_page') : mode.startsWith('native') ? stdout.includes('NATIVE_DIAGNOSTIC_COMPLETE') : mode === 'access' ? stdout.includes('ACCESS_DIAGNOSTIC_COMPLETE') && connections === baseline : ['cancel', 'deadline'].includes(mode) ? stdout.includes('OWNED_ROOT_AND_CHILD_READY') : stdout.trim() === 'v24.24.0';
    const correctExit = mode === 'cancel' ? !result.timedOut : mode === 'deadline' ? result.timedOut : result.exitCode === 0 && !result.timedOut;
    if (!correctExit || !expected || child.warnings.length) throw new Error('Native diagnostic invariant failed');
    if (['cancel', 'deadline'].includes(mode)) {
      if (!lifecycleIdentities || lifecycleIdentities.some(handle => waitHandle(handle, 0) !== 0)) throw new Error('Owned native tree remained alive');
      if (waitHandle(ownedHandles[0], 0) !== 258) throw new Error('Unrelated task control was terminated');
      progress('retained root and descendant handles signaled; unrelated synthetic task process still alive');
    }
  } else if (process.argv[2] !== 'probe') throw new Error('Explicit probe or version mode required');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  phase = 'stopping';
  if (child) { child.kill(); await child.wait().catch(() => {}); child.dispose(); }
  if (survivor) { survivor.kill(); await new Promise(resolve => { if (survivor.exitCode !== null || survivor.signalCode !== null) resolve(); else survivor.once('exit', resolve); }); }
  for (const handle of ownedHandles) closeHandle(handle);
  await new Promise(resolve => listener.close(resolve));
  fs.unlinkSync(canary);
  clearInterval(heartbeat);
  phase = 'disposed';
  progress('native proof ownership released');
}
