import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { collectEvent, parseTargets } from "../../scripts/golden/Cdp";
import { buildOverlay, parseReadiness, scanSidecarLog, scanTerminalLog } from "../../scripts/golden/DesktopCheck";

const { DEFAULT_DEV_PORT } = (await import(`../../apps/${HARNESS_NAME}-app/DevPort`)) as { DEFAULT_DEV_PORT: number };

describe("scanSidecarLog", () => {
  test.each([
    ["an allow-listed busy line", ["api: warn database is busy, retrying"], 0],
    ["a real error", ["api: error EADDRINUSE 127.0.0.1"], 1],
    ["a warn level line", ['{"level":"warn","msg":"slow"}'], 1],
    ["an error text that is not the sidecar's", ["vite: error in a module"], 0],
    ["a clean sidecar line", ["api: listening"], 0],
  ])("%s", (_name, lines, failing) => {
    expect(scanSidecarLog(lines)).toHaveLength(failing);
  });
});

describe("scanTerminalLog", () => {
  test.each([
    ["a locked exe", ["error: failed to remove file: Access is denied (os error 5)"], 1],
    ["a panic", ["thread main panicked at src/lib.rs"], 1],
    ["a failed cargo build", ["error: could not compile `app`"], 1],
    ["a cargo warning and a vite line", ["warning: unused import", "VITE v6 ready"], 0],
  ])("%s", (_name, lines, failing) => {
    expect(scanTerminalLog(lines).failures).toHaveLength(failing);
  });

  test("warnings and Vite lines are counted, not failed", () => {
    const scan = scanTerminalLog(["warning: a", "warning: b", "VITE ready", "other"]);
    expect([scan.cargoWarnings, scan.viteLines]).toEqual([2, 1]);
  });
});

describe("parseReadiness", () => {
  test.each([
    ["nothing yet", [], false, undefined],
    ["cargo finished", ["    Finished `dev` profile in 3s"], true, undefined],
    ["listening line", ['{"event":"listening","port":5,"url":"http://127.0.0.1:5"}'], false, 5],
  ])("%s", (_name, lines, finished, port) => {
    const ready = parseReadiness(lines);
    expect([ready.finished, ready.listening?.port]).toEqual([finished, port]);
  });
});

describe("buildOverlay", () => {
  test("an own identifier and the port in devUrl and devCsp", () => {
    const overlay = buildOverlay("G51", 4321);
    expect(overlay.identifier).toBe("com.agentharness.desktop.gateg51");
    expect(overlay.build.devUrl).toBe("http://localhost:4321");
    expect(overlay.app.security.devCsp).toContain("ws://localhost:4321");
  });

  test("never the default dev port", () => {
    expect(JSON.stringify(buildOverlay("G51", 4321))).not.toContain(String(DEFAULT_DEV_PORT));
  });
});

describe("Cdp", () => {
  test("parseTargets keeps the pages with a socket", () => {
    const targets = parseTargets([{ type: "page", url: "http://x", webSocketDebuggerUrl: "ws://a" }, { type: "worker", webSocketDebuggerUrl: "ws://b" }, { type: "page", url: "y" }]);
    expect(targets.map((target) => target.webSocketDebuggerUrl)).toEqual(["ws://a"]);
  });

  test("parseTargets of a non-list is empty", () => {
    expect(parseTargets({})).toEqual([]);
  });

  test.each([
    ["console error", { method: "Runtime.consoleAPICalled", params: { type: "error", args: [{ value: "boom" }] } }, "boom"],
    ["console warning", { method: "Runtime.consoleAPICalled", params: { type: "warning", args: [{ description: "w" }] } }, "w"],
    ["exception", { method: "Runtime.exceptionThrown", params: { exceptionDetails: { exception: { description: "TypeError" } } } }, "TypeError"],
    ["error log entry", { method: "Log.entryAdded", params: { entry: { level: "error", text: "net" } } }, "net"],
  ])("collectEvent finds a %s", (_name, message, text) => {
    expect(collectEvent(message)?.text).toBe(text);
  });

  test.each([
    ["console log", { method: "Runtime.consoleAPICalled", params: { type: "log", args: [] } }],
    ["info log entry", { method: "Log.entryAdded", params: { entry: { level: "info", text: "i" } } }],
    ["a response", { id: 1, result: {} }],
  ])("collectEvent ignores a %s", (_name, message) => {
    expect(collectEvent(message)).toBeUndefined();
  });
});
