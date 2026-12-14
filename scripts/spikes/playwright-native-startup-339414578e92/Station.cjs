// Fixed native differential only: NULL station open-or-create can reuse a
// logon-session object. Never changes its DACL, selects it, or opens its UI.
const ffi = require('koffi');
const fs = require('node:fs');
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
if (!getSecurity(current(), securityKind, relative, relative.length, needed)) throw new Error('DACL query failed=' + error());
const present = [false], dacl = [null], defaulted = [false];
if (!getDacl(relative, present, dacl, defaulted) || !init(absolute, 1) || !setDacl(absolute, present[0], dacl[0], defaulted[0])) throw new Error('Descriptor construction failed=' + error());
const attributes = { nLength: ffi.sizeof(attributesType), lpSecurityDescriptor: absolute, bInheritHandle: false };
for (const access of [0x80000008, 0x0000000a]) {
  const handle = create(null, 0, access, attributes);
  const lastError = handle ? 0 : error();
  if (handle && !close(handle)) throw new Error('Owned empty station cleanup failed');
  console.log(JSON.stringify({ operation: 'CreateWindowStationW', access, error: lastError, handleClosed: !!handle }));
}
if (process.argv[2]) {
  try { fs.readFileSync(process.argv[2]); throw new Error('Outside canary read allowed'); }
  catch (e) { if (!['EPERM', 'EACCES'].includes(e.code)) throw e; console.log('outside_read_denied=' + e.code); }
}
console.log('FIXED_NATIVE_COMPLETE');
