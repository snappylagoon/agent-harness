/**
 * A Windows Job Object with kill-on-close around the engine (docs/specs/DOCK_WORKSPACE_PLAN.md, D4a "What changes in D4", item 4): every
 * process the engine starts (a shell, its grandchildren, also one that left the console) is killed when the engine process ends, however it ends.
 * Done through `kernel32` with Bun's FFI; it is a no-op (false) on other systems and wherever the calls fail (a job that forbids nesting, no FFI).
 * The process cannot be taken out of the job again: call it once, from the program that serves (`Serve.ts`), never from a library or a test.
 */

const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9;
/** `sizeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)` on 64-bit Windows; `LimitFlags` sits at offset 16. */
const INFO_BYTES = 144;
const LIMIT_FLAGS_OFFSET = 16;

let installed = false;

/** Put this process in a kill-on-close job; true when it is (now or before). Never throws. */
export function killChildrenOnExit(platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") {
    return false;
  }
  if (installed) {
    return true;
  }
  try {
    // bun:ffi is loaded only here: a host that never runs this (tests, other systems) does not touch it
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
    // the handle is kept open on purpose: closing it (the process ending) is what kills the job
    installed = true;
    return true;
  } catch {
    return false;
  }
}
