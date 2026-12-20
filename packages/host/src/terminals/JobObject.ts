
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9;
const INFO_BYTES = 144;
const LIMIT_FLAGS_OFFSET = 16;

let installed = false;

export function killChildrenOnExit(platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") {
    return false;
  }
  if (installed) {
    return true;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
    const kernel = dlopen("kernel32.dll", {
      CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
      SetInformationJobObject: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
      AssignProcessToJobObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      GetCurrentProcess: { args: [], returns: FFIType.ptr },
    });
    const job = kernel.symbols.CreateJobObjectW(null, null);
    if (job === null || job === 0) {
      return false;
    }
    const info = new Uint8Array(INFO_BYTES);
    new DataView(info.buffer).setUint32(LIMIT_FLAGS_OFFSET, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, true);
    if (kernel.symbols.SetInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, ptr(info), INFO_BYTES) === 0) {
      return false;
    }
    if (kernel.symbols.AssignProcessToJobObject(job, kernel.symbols.GetCurrentProcess()) === 0) {
      return false;
    }
    installed = true;
    return true;
  } catch {
    return false;
  }
}
