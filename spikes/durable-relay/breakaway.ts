// Throwaway: CreateProcessW via bun:ffi with explicit creation flags.
import { dlopen, FFIType, ptr } from "bun:ffi";
const k = dlopen("kernel32.dll", {
  CreateProcessW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.i32, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  GetLastError: { args: [], returns: FFIType.u32 },
  CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
});
export const CREATE_BREAKAWAY_FROM_JOB = 0x01000000, DETACHED_PROCESS = 0x8, NEW_GROUP = 0x200, NO_WINDOW = 0x08000000;
export function createProcess(cmd: string, flags: number): { pid: number } | { error: number } {
  const w = Buffer.from(cmd + "\0", "utf16le");
  const si = Buffer.alloc(104); si.writeUInt32LE(104, 0);
  const pi = Buffer.alloc(24);
  const ok = k.symbols.CreateProcessW(null, ptr(w), null, null, 0, flags, null, null, ptr(si), ptr(pi));
  if (!ok) return { error: k.symbols.GetLastError() };
  return { pid: pi.readUInt32LE(16) };
}
