import { randomUUID } from "node:crypto";
import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { plainWindowsPath } from "../src/features/rebuild/Plan";

export const DESKTOP_SHORTCUT = "Agent Harness.lnk";

// Build a fresh link so flags from a previous shortcut cannot carry over.
export function refreshDesktopShortcut(folder: string, checkout = folder): void {
  if (process.platform !== "win32") return;
  const destination = join(folder, DESKTOP_SHORTCUT);
  const temporary = join(folder, ".shortcut-" + randomUUID() + ".lnk");
  const script = [
    "$ErrorActionPreference='Stop'",
    "$shell=New-Object -ComObject WScript.Shell",
    "$link=$shell.CreateShortcut($env:LINK_FILE)",
    "$link.TargetPath=$env:LINK_BUN",
    "$link.Arguments='run agha:launch:windows:local'",
    "$link.WorkingDirectory=$env:LINK_ROOT",
    "$link.IconLocation=$env:LINK_ICON + ',0'",
    "$link.WindowStyle=7",
    "$link.Description='Start Agent Harness with your existing sessions. Restarts the desktop if open.'",
    "$link.Save()",
    "$saved=$shell.CreateShortcut($env:LINK_FILE)",
    "if ($saved.TargetPath -ne $env:LINK_BUN -or $saved.WorkingDirectory -ne $env:LINK_ROOT -or $saved.Arguments -ne $link.Arguments) {throw 'Invalid desktop shortcut'}",
  ].join("; ");
  try {
    const powershell = join(process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
    const result = Bun.spawnSync([powershell, "-NoProfile", "-NonInteractive", "-Command", script], {
      env: {
        ...process.env,
        LINK_FILE: plainWindowsPath(temporary),
        LINK_BUN: plainWindowsPath(process.execPath),
        LINK_ROOT: plainWindowsPath(checkout),
        LINK_ICON: plainWindowsPath(join(checkout, "apps/agent-harness-app/src-tauri/target/debug/agent-harness-app.exe")),
      },
      windowsHide: true, timeout: 10000,
    });
    if (!result.success) throw new Error(result.stderr.toString().trim() || "Desktop shortcut creation failed");
    renameSync(temporary, destination);
    console.log("Updated " + destination);
  } finally {
    rmSync(temporary, { force: true });
  }
}
