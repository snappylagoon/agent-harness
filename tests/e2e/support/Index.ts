// The stable API of the WebView2 harness; specs (tests/e2e/*.webview2.ts) import from here only.
//
//   startDesktop(options: { scenario: string; plugins: string; dataDir?: string; env?: Record<string,string>; startTimeoutMs?: number }): Promise<Desktop>
//     Desktop = { page, browserContext, runDir, dataDir, workspacesDir, stop(): Promise<void> }; throws BUILD_HINT when the app is not built
//   desktopExe(): string | null              BUILD_HINT: string      (the CDP attach is refused by the shell in every normal build: docs/WEBVIEW2_TESTS.md)
//   managedDesktopExe(): string | null       MANAGED_BUILD_HINT: string      (target/debug exe of `bun run app:desktop:local:build`, for UI Automation specs)
//   DESKTOP_PLUGINS: string      the config/plugins.desktop.yaml a run copies and edits
//   sendMessage(page, text): Promise<void>
//   approveAsk(page, timeoutMs?): Promise<{ tool: string; text: string }>
//   waitForAssistantText(page, text, timeoutMs?): Promise<void>
//   reload(page, timeoutMs?): Promise<void>
//   axeSnapshot(page): Promise<{ violations: string[]; structure: string[] }>
//   makeRepo(root, name, files?): string      seedProject(root): { projectDir, alpha, beta }
//   seedEscape(root): { inside, outside, link }      seedManyFiles(root, count?): string
//   waitFor(condition, timeoutMs, label, everyMs?): Promise<T>   (prints and throws `STALE: <label>`)
//   freePort(): Promise<number>      startProcess(name, command, args, { runDir, env?, cwd? })      killTree(pid)      registerPid(pid)      cleanupAll()
export { approveAsk, axeSnapshot, reload, sendMessage, waitForAssistantText } from "./Chat";
export type { AskSeen, AxeDigest } from "./Chat";
export { BUILD_HINT, MANAGED_BUILD_HINT, desktopExe, managedDesktopExe, startDesktop } from "./Desktop";
export type { Desktop, DesktopOptions } from "./Desktop";
export { DESKTOP_PLUGINS } from "./PluginsFile";
export { freePort } from "./Ports";
export { cleanupAll, killTree, registerPid, startProcess, waitFor } from "./Process";
export { dropRightOf, paneOf, palette, panes } from "./Dock";
export { makeRepo, seedEscape, seedManyFiles, seedProject } from "./Seed";
