// Throwaway: stands in for the engine. Spawns a detached child, reports its pid.
import { writeFileSync } from "node:fs";
const [pidFile, hb, mode] = process.argv.slice(2) as [string, string, string];
const bun = process.execPath;
let child: any;
import { createProcess, CREATE_BREAKAWAY_FROM_JOB, DETACHED_PROCESS, NEW_GROUP, NO_WINDOW } from "./breakaway";
if (mode === "launcher") {
  const r = createProcess(`"${bun}" "${import.meta.dir}/launcher.ts" "${hb}"`, DETACHED_PROCESS | NEW_GROUP | NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB);
  if (!("pid" in r)) writeFileSync(pidFile, "ERR " + r.error);
  else { await Bun.sleep(1500); writeFileSync(pidFile, require("node:fs").readFileSync(hb + ".pid", "utf8")); }
  setTimeout(() => process.exit(0), 40_000);
} else if (mode === "breakaway" || mode === "ffi-plain") {
  const flags = DETACHED_PROCESS | NEW_GROUP | NO_WINDOW | (mode === "breakaway" ? CREATE_BREAKAWAY_FROM_JOB : 0);
  const r = createProcess(`"${bun}" "${import.meta.dir}/child.ts" "${hb}"`, flags);
  writeFileSync(pidFile, "pid" in r ? String(r.pid) : "ERR CreateProcess GetLastError=" + r.error);
  setTimeout(() => process.exit(0), 40_000);
} else try {
  if (mode === "ps-breakaway") {
    // raw CreateProcess with CREATE_BREAKAWAY_FROM_JOB via PowerShell helper is not available from Bun; use libuv detached
    child = Bun.spawn([bun, import.meta.dir + "/child.ts", hb], { detached: true, stdio: ["ignore", "ignore", "ignore"] });
  } else {
    child = Bun.spawn([bun, import.meta.dir + "/child.ts", hb], { detached: mode !== "attached", stdio: ["ignore", "ignore", "ignore"] });
  }
  child.unref();
  writeFileSync(pidFile, String(child.pid));
} catch (e) { writeFileSync(pidFile, "ERR " + e); }
setTimeout(() => process.exit(0), 40_000); // parent also self-limits
