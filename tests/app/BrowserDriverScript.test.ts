import { boxes } from "./DriverLayout";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { BROWSER_CONTROLLER_LIMITS } from "@agent-harness/protocol/BrowserAutomation";
import {
  BROWSER_DRIVER_CODE_STATUS, BROWSER_DRIVER_GLOBAL_KEY, BROWSER_DRIVER_INIT_GLOBAL, BROWSER_DRIVER_LIMITS, BROWSER_DRIVER_RESULT_CODE_MAP, BROWSER_DRIVER_TEXT_MAX_CHARS,
  BrowserDriverActionKind, BrowserDriverCommand, BrowserDriverResultCode, BrowserDriverStatus, browserDriverResult,
} from "@agent-harness/protocol/BrowserDriverScript";

// happy-dom has no layout. The shared stubs of DriverLayout.ts are imported first because the Fence test below loads driver modules into the shared DOM, and they capture
// prototype members once for the whole run. The script itself runs in a window of its own, with its own prototypes: stubbed here, over the same boxes.
// happy-dom is a dependency of the registrator, not of this repo: it is resolved from there.
const nodeRequire = createRequire(import.meta.url);
const { Window } = (await import(nodeRequire.resolve("happy-dom", { paths: [nodeRequire.resolve("@happy-dom/global-registrator")] }))) as { Window: new (options: { url: string }) => object };
const win = new Window({ url: "https://page.test/" }) as unknown as Window;
const stub = win as unknown as { Element: { prototype: Record<string, unknown> }; Document: { prototype: Record<string, unknown> }; document: Document; eval(code: string): unknown; innerWidth: number; innerHeight: number };
stub.Element.prototype.getBoundingClientRect = function (this: object) {
  const { x, y, width, height } = boxes.get(this) ?? { x: 0, y: 0, width: 0, height: 0 };
  return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height };
};
stub.Document.prototype.elementsFromPoint = function () {
  return Array.from(stub.document.querySelectorAll("*")).filter((element) => boxes.has(element)).reverse();
};
stub.innerWidth = 1000;
stub.innerHeight = 800;
const document = stub.document;

const NONCE = "test-nonce-0123456789";
// the app's folder is found through the workspace alias, so the project's name is not spelled here
const APP_SCRIPTS = dirname(Bun.resolveSync("@agent-harness/app-scripts/BuildBrowserDriver", import.meta.dir));
const ARTIFACT = join(APP_SCRIPTS, "..", "src-tauri", "src", "browser", "driver", "driver_script.js");
const source = readFileSync(ARTIFACT, "utf8");
const load = (): void => void stub.eval(source);

(win as unknown as Record<string, unknown>)[BROWSER_DRIVER_INIT_GLOBAL] = { nonce: NONCE };
load();
interface Handle { handle(command: unknown): Promise<Record<string, any> | null>; handleJson(text: string): Promise<string> }
const handleOf = (): Handle | undefined => (win as unknown as Record<symbol, Handle | undefined>)[Symbol.for(BROWSER_DRIVER_GLOBAL_KEY)];
const driver = handleOf() as Handle;

let counter = 0;
const send = (command: string, payload: unknown, extra: Record<string, unknown> = {}) =>
  driver.handle({ nonce: NONCE, requestId: `r${counter++}`, frameId: "f0", command, payload, ...extra });
const place = (element: Element): void => void boxes.set(element, { x: 100, y: 100, width: 50, height: 20 });
const SNAPSHOT = { max_nodes: 100, max_text_chars: 5000, interactive_only: false, scope_ref: null };
const refOf = async (): Promise<string> => /\[ref=(\S+?)\]/.exec((await send(BrowserDriverCommand.Snapshot, SNAPSHOT))?.result.tree)?.[1] as string;

describe("driver artifact", () => {
  test("is one IIFE with no import, require or zod", () => {
    expect(source).toMatch(/^\/\*[^]*?\*\/\n\(\(\) => \{/);
    expect(source).not.toMatch(/^\s*import\s|\brequire\(|\bzod\b/m);
  });

  test("equals a fresh build", async () => {
    const { buildDriverScript } = await import("@agent-harness/app-scripts/BuildBrowserDriver");
    expect(source.replace(/\r\n/g, "\n")).toBe(await buildDriverScript());
  });

  test("installs once: a second injection keeps the first handle", () => {
    load();
    expect(handleOf()).toBe(driver);
  });

  test("the init global is deleted after it is read", () => {
    expect(BROWSER_DRIVER_INIT_GLOBAL in win).toBe(false);
  });
});

describe("nonce", () => {
  test.each([
    ["missing", { requestId: "a", frameId: "f0", command: "hello" }],
    ["wrong", { nonce: "nope", requestId: "a", frameId: "f0", command: "hello" }],
    ["not a string", { nonce: 1, requestId: "a", frameId: "f0", command: "hello" }],
    ["not an object", "hello"],
  ])("a command with a %s nonce is dropped", async (_name, command) => {
    expect(await driver.handle(command)).toBeNull();
  });

  test("handleJson answers null for bad JSON and for a wrong nonce", async () => {
    expect(await driver.handleJson("{")).toBe("null");
    expect(await driver.handleJson(JSON.stringify({ nonce: "x", requestId: "a", frameId: "f0", command: "hello" }))).toBe("null");
  });

  test("hello answers the frame, the document and the version", async () => {
    const reply = await send(BrowserDriverCommand.Hello, null);
    expect(reply).toMatchObject({ nonce: NONCE, frameId: "f0", ok: true, result: { frame_id: "f0", is_top: true, version: 1 } });
  });
});

describe("commands", () => {
  test("snapshot returns a fenced tree", async () => {
    document.body.innerHTML = `<button id="t">Go</button>`;
    place(document.getElementById("t") as Element);
    const reply = await send(BrowserDriverCommand.Snapshot, SNAPSHOT);
    expect(reply?.ok).toBe(true);
    expect(reply?.result.tree).toMatch(/^\[UNTRUSTED_PAGE_CONTENT nonce=[0-9a-f]+ origin=[^\]]+\]\n[^]*button[^]*\n\[\/UNTRUSTED_PAGE_CONTENT nonce=[0-9a-f]+\]$/);
    expect(reply?.result.node_count).toBeGreaterThan(0);
  });

  test("act click answers ok and mutated, in the contract shape", async () => {
    document.body.innerHTML = `<button id="t">Go</button>`;
    const button = document.getElementById("t") as HTMLElement;
    place(button);
    let clicks = 0;
    button.addEventListener("click", () => (clicks += 1));
    const reply = await send(BrowserDriverCommand.Act, { kind: BrowserDriverActionKind.Click, ref: await refOf(), text: null, deadline_ms: 1000, interior: null });
    expect(browserDriverResult(reply?.result)).toEqual({ status: BrowserDriverStatus.Ok, mutated: true });
    expect(clicks).toBe(1);
  });

  test("act on a stale ref is refused stale_element or not_found, in the contract shape", async () => {
    document.body.innerHTML = `<button id="t">Go</button>`;
    place(document.getElementById("t") as Element);
    const ref = await refOf();
    document.body.innerHTML = "";
    const reply = await send(BrowserDriverCommand.Act, { kind: BrowserDriverActionKind.Click, ref, text: null, deadline_ms: 1000, interior: null });
    const result = browserDriverResult(reply?.result);
    expect(result).toMatchObject({ status: BrowserDriverStatus.Refused, mutated: false });
    const codes: string[] = [BrowserDriverResultCode.StaleElement, BrowserDriverResultCode.Detached, BrowserDriverResultCode.NotFound];
    expect(codes).toContain((result as { code: string }).code);
  });

  test("read, grep and settle answer ok", async () => {
    document.body.innerHTML = `<main><p>needle in a haystack</p></main>`;
    expect((await send(BrowserDriverCommand.Read, { max_chars: 1000 }))?.result.text).toContain("needle");
    expect((await send(BrowserDriverCommand.Grep, { pattern: "needle", max_matches: 5 }))?.result.match_count).toBe(1);
    expect((await send(BrowserDriverCommand.Settle, { cap_ms: 100 }))?.result).toMatchObject({ settled: expect.any(Boolean) });
  });

  test.each([
    ["an unknown command", "explode", {}],
    ["a snapshot with a missing field", BrowserDriverCommand.Snapshot, { max_nodes: 5 }],
    ["a snapshot over the node limit", BrowserDriverCommand.Snapshot, { ...SNAPSHOT, max_nodes: BROWSER_DRIVER_LIMITS.snapshotNodes + 1 }],
    ["an act with an unknown kind", BrowserDriverCommand.Act, { kind: "teleport", ref: "f0e1", text: null, deadline_ms: 10, interior: null }],
    ["a click that carries text", BrowserDriverCommand.Act, { kind: "click", ref: "f0e1", text: "x", deadline_ms: 10, interior: null }],
    ["a type without text", BrowserDriverCommand.Act, { kind: "type", ref: "f0e1", text: null, deadline_ms: 10, interior: null }],
    ["a grep with a bad flag", BrowserDriverCommand.Grep, { pattern: "a", flags: "z", max_matches: 1 }],
  ])("%s is a fault invalid_request", async (_name, command, payload) => {
    const reply = await send(command, payload);
    expect(reply).toMatchObject({ ok: false, fault: { code: BrowserDriverResultCode.InvalidRequest } });
  });

  test("a command for an unknown frame is a fault invalid_request", async () => {
    expect(await send(BrowserDriverCommand.Hello, null, { frameId: "f77" })).toMatchObject({ ok: false, fault: { code: BrowserDriverResultCode.InvalidRequest } });
  });

  test("an accessor on a page-built payload is never invoked", async () => {
    let called = false;
    const payload = { ...SNAPSHOT };
    Object.defineProperty(payload, "scope_ref", { get: () => ((called = true), null), enumerable: true });
    expect((await send(BrowserDriverCommand.Snapshot, payload))?.ok).toBe(true);
    expect(called).toBe(false);
  });
});

describe("contract constants", () => {
  test("the dependency-free codes equal the zod-side contract", () => {
    for (const code of Object.values(BrowserDriverResultCode)) expect(BROWSER_DRIVER_CODE_STATUS[code]).toBe(BROWSER_DRIVER_RESULT_CODE_MAP[code].kind);
    expect(BROWSER_DRIVER_TEXT_MAX_CHARS).toBe(BROWSER_CONTROLLER_LIMITS.typeChars);
    expect(BROWSER_DRIVER_LIMITS).toEqual({ snapshotNodes: BROWSER_CONTROLLER_LIMITS.snapshotNodes, snapshotTextChars: BROWSER_CONTROLLER_LIMITS.snapshotTextChars, actionDurationMs: BROWSER_CONTROLLER_LIMITS.actionDurationMs });
  });
});

describe("fence", () => {
  test("the nonce differs between two calls", async () => {
    const { fenceUntrusted } = await import("@/features/browser/script/Fence");
    const nonceOf = (text: string): string => /nonce=([0-9a-f]+)/.exec(text)?.[1] as string;
    expect(nonceOf(fenceUntrusted("a", "https://x.test"))).not.toBe(nonceOf(fenceUntrusted("a", "https://x.test")));
  });
});
