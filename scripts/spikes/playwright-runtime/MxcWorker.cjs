// Fixed synthetic source, copied into the read-only runtime fixture before launch.
const fs = require('node:fs');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');
const scratch = process.env.TEMP;
fs.mkdirSync(scratch, { recursive: true });
const mode = process.argv[2];
async function diagnostics() {
  if (mode === 'native') {
    const ffi = require('koffi');
    const kernel = ffi.load('kernel32.dll'), user = ffi.load('user32.dll'), advapi = ffi.load('advapi32.dll');
    const error = kernel.func('uint32 __stdcall GetLastError()');
    const close = user.func('bool __stdcall CloseWindowStation(void *)');
    const attributesType = ffi.struct('TaskSecurityAttributes', { nLength: 'uint32', lpSecurityDescriptor: 'void *', bInheritHandle: 'bool' });
    const create = user.func('CreateWindowStationW', 'void *', ['str16', 'uint32', 'uint32', ffi.pointer(attributesType)]);
    const current = user.func('void * __stdcall GetProcessWindowStation()');
    const getSecurity = user.func('bool __stdcall GetUserObjectSecurity(void *, void *, void *, uint32, void *)');
    const getDacl = advapi.func('bool __stdcall GetSecurityDescriptorDacl(void *, _Out_ bool *, _Out_ void **, _Out_ bool *)');
    const init = advapi.func('bool __stdcall InitializeSecurityDescriptor(void *, uint32)');
    const setDacl = advapi.func('bool __stdcall SetSecurityDescriptorDacl(void *, bool, void *, bool)');
    const relative = Buffer.alloc(65536), absolute = Buffer.alloc(40), securityKind = Buffer.alloc(4), needed = Buffer.alloc(4);
    securityKind.writeUInt32LE(4);
    if (!getSecurity(current(), securityKind, relative, relative.length, needed)) throw new Error('Current station DACL query failed=' + error());
    const present = [false], dacl = [null], defaulted = [false];
    if (!getDacl(relative, present, dacl, defaulted) || !init(absolute, 1) || !setDacl(absolute, present[0], dacl[0], defaulted[0])) throw new Error('Task station security descriptor construction failed=' + error());
    const attributes = { nLength: ffi.sizeof(attributesType), lpSecurityDescriptor: absolute, bInheritHandle: false };
    // NULL may reopen a logon-session station; a returned handle does not prove
    // exclusive creation. Never changes an existing station ACL or desktop.
    for (const access of [0x80000008, 0x0000000a]) {
      const handle = create(null, 0, access, attributes);
      console.log(JSON.stringify({ operation: 'CreateWindowStationW', access, error: handle ? 0 : error() }));
      if (handle) close(handle);
    }
    console.log('NATIVE_DIAGNOSTIC_COMPLETE');
  } else if (mode === 'access') {
    const canary = process.argv[3], port = Number(process.argv[4]);
    for (const operation of ['read', 'write']) {
      try {
        if (operation === 'read') fs.readFileSync(canary); else fs.appendFileSync(canary, 'unexpected');
        throw new Error('Outside synthetic ' + operation + ' unexpectedly succeeded');
      } catch (error) {
        if (!['EPERM', 'EACCES'].includes(error.code)) throw error;
        console.log('outside_' + operation + '_denied=' + error.code);
      }
    }
    await new Promise((resolve, reject) => {
      const socket = require('node:net').connect({ host: '127.0.0.1', port });
      socket.setTimeout(1500);
      socket.once('connect', () => { socket.destroy(); reject(new Error('Direct socket unexpectedly connected')); });
      socket.once('error', error => { console.log('direct_socket_denied=' + error.code); socket.destroy(); resolve(); });
      socket.once('timeout', () => { console.log('direct_socket_blocked_timeout'); socket.destroy(); resolve(); });
    });
    console.log('ACCESS_DIAGNOSTIC_COMPLETE');
  } else if (mode === 'cancel' || mode === 'deadline') {
    const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    fs.writeFileSync(path.join(process.argv[3], 'owned-child.json'), JSON.stringify({ root: process.pid, child: child.pid }));
    console.log('OWNED_ROOT_AND_CHILD_READY=' + JSON.stringify({ root: process.pid, child: child.pid }));
    setInterval(() => {}, 1000);
  }
}
async function main() {
  if (['native', 'access', 'cancel', 'deadline'].includes(mode)) return diagnostics();
  let browser, context;
  try {
    console.log('worker_node=' + process.version);
    console.log('playwright=' + require('@playwright/test/package.json').version);
    browser = await chromium.launch({ headless: true, chromiumSandbox: true, timeout: 15000, ...(mode === 'browser_full' ? { channel: 'chromium' } : {}), args: ['--enable-logging=stderr'] });
    console.log('browser_version=' + browser.version());
    if (browser.version() !== '160.0.8195.19') throw new Error('Pinned browser version mismatch');
    context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    await page.setContent('<title>Owned native fixture</title><h1>Native isolated page</h1>');
    await expect(page.getByRole('heading')).toHaveText('Native isolated page');
    await page.screenshot({ path: path.join(scratch, 'native-proof.png') });
    console.log('ASSERTION_PASSED=owned_native_page');
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
    console.log('worker_context_and_browser_closed');
  }
}
main().catch(error => { console.error(String(error.stack).slice(0, 12000)); process.exitCode = 1; });
