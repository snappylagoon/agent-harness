import "./DomRegister";
import { beforeEach, describe, expect, test } from "bun:test";
import { BrowserDriverActionKind, BrowserDriverResultCode } from "@agent-harness/protocol/BrowserDriverScript";

// The driver captures prototype members when it loads, so the layout stubs (happy-dom has no layout) are installed before it is imported.
const boxes = new WeakMap<Element, { x: number; y: number; width: number; height: number }>();
Element.prototype.getBoundingClientRect = function (this: Element) {
  const { x, y, width, height } = boxes.get(this) ?? { x: 0, y: 0, width: 0, height: 0 };
  return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height } as DOMRect;
};
let covers: Element[] = [];
Document.prototype.elementsFromPoint = function () {
  return [...covers, ...Array.from(document.querySelectorAll("*")).filter((element) => boxes.has(element)).reverse()];
};
Object.defineProperty(window, "innerWidth", { value: 1000, configurable: true });
Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });

const { act, UPLOAD_MAX_BYTES } = await import("@/features/browser/script/Actions");
const { ActionabilityCheck, checksFor, nextActionability, startActionability } = await import("@/features/browser/script/Actionability");
const { createRefTable } = await import("@/features/browser/script/Refs");
const { nextSettle, settle, startSettle } = await import("@/features/browser/script/Settle");
import type { ActionabilityEvent, ActionabilityState, ActionOptions } from "@/features/browser/script/Actionability";
import type { SettleEvent } from "@/features/browser/script/Settle";

const Kind = BrowserDriverActionKind;
const Code = BrowserDriverResultCode;
// The DOM emulation's DataTransfer accepts only its own File class (the registration restores the native one), so uploads use a plain stand-in.
class FakeTransfer {
  readonly files: File[] = [];
  readonly items = { add: (file: File): void => { this.files.push(file); } };
}
Object.defineProperty(globalThis, "DataTransfer", { value: FakeTransfer, writable: true, configurable: true });
let clock = 0;
const env = { now: () => clock, nextFrame: async () => { clock += 16; } };
const refs = createRefTable(0);
const q = (selector: string): HTMLElement => document.querySelector(selector) as HTMLElement;
const place = (element: Element, x = 100, y = 100): void => {
  boxes.set(element, { x, y, width: 50, height: 20 });
};
const setup = (markup: string, at: [number, number] = [100, 100]): HTMLElement => {
  document.body.innerHTML = markup;
  const target = q("#t");
  place(target, ...at);
  return target;
};
const run = (element: Element, kind: BrowserDriverActionKind, extra: { text?: string; interior?: { x: number; y: number } } = {}, options?: ActionOptions, files?: { name: string; type: string; bytesBase64: string }[]) =>
  act({ kind, ref: refs.refFor(element), text: extra.text ?? null, deadlineMs: 100, interior: extra.interior ?? null }, { refs, env, ...(options === undefined ? {} : { options }), ...(files === undefined ? {} : { files }) });
const record = (element: Element, types: string[]): string[] => {
  const seen: string[] = [];
  for (const type of types) element.addEventListener(type, () => seen.push(type));
  return seen;
};

beforeEach(() => {
  clock = 0;
  covers = [];
  document.body.innerHTML = "";
  (document as unknown as Record<string, unknown>).execCommand = undefined;
});

const A = ActionabilityCheck;
const checking = (check: ActionabilityState extends infer S ? never : never): never => check;
void checking;
describe("nextActionability", () => {
  const start = startActionability(Kind.Click);
  const at = (check: string, extra: object = {}): ActionabilityState => ({ phase: "checking", check, queue: [], stableFrames: 0, last: null, ...extra }) as ActionabilityState;
  test.each<[string, ActionabilityState, ActionabilityEvent, object]>([
    ["passed advances", start, { kind: "passed" }, { phase: "checking", check: A.Visible }],
    ["last passed ends", at(A.Enabled), { kind: "passed" }, { phase: "passed" }],
    ["rect equal counts", at(A.Stable), { kind: "frame", rectEqual: true }, { phase: "checking", stableFrames: 1 }],
    ["second equal frame passes", at(A.Stable, { stableFrames: 1 }), { kind: "frame", rectEqual: true }, { phase: "passed" }],
    ["moved rect resets", at(A.Stable, { stableFrames: 1 }), { kind: "frame", rectEqual: false }, { phase: "checking", stableFrames: 0 }],
    ["frame outside stable ignored", at(A.Visible), { kind: "frame", rectEqual: true }, { phase: "checking", check: A.Visible }],
    ["final failure refuses", at(A.Attached), { kind: "failed", code: Code.Detached, retry: false }, { phase: "refused", code: Code.Detached }],
    ["retry failure stays", at(A.Visible), { kind: "failed", code: Code.NotVisible, retry: true }, { phase: "checking", check: A.Visible, last: { code: Code.NotVisible } }],
    ["deadline reports last failure", at(A.Enabled, { last: { code: Code.NotEnabled } }), { kind: "deadline" }, { phase: "timed_out", code: Code.NotEnabled }],
    ["deadline without failure", at(A.Stable), { kind: "deadline" }, { phase: "timed_out", code: Code.Timeout }],
    ["cancel refuses", at(A.Stable), { kind: "cancel" }, { phase: "refused", code: Code.Cancelled }],
    ["passed state absorbs", { phase: "passed" }, { kind: "failed", code: Code.Occluded, retry: false }, { phase: "passed" }],
    ["refused state absorbs", { phase: "refused", code: Code.Detached }, { kind: "passed" }, { phase: "refused", code: Code.Detached }],
  ])("%s", (_name, state, event, expected) => {
    expect(nextActionability(state, event)).toMatchObject(expected);
  });

  test("plans per kind", () => {
    expect(checksFor(Kind.Click)).toEqual([A.Attached, A.Visible, A.ScrolledIntoView, A.Stable, A.Enabled, A.ReceivesEvents]);
    expect(checksFor(Kind.Wait)).toEqual([]);
  });
});

describe("nextSettle", () => {
  const tick = (at: number, over: Partial<Extract<SettleEvent, { kind: "tick" }>> = {}): SettleEvent => ({ kind: "tick", at, mutated: false, inflight: 0, animations: 0, ...over });
  test.each<[string, SettleEvent, string]>([
    ["quiet after the windows", tick(500), "quiet"],
    ["too early", tick(400), "watching"],
    ["mutation restarts", tick(600, { mutated: true }), "watching"],
    ["in-flight request blocks", tick(900, { inflight: 1 }), "watching"],
    ["running animation blocks", tick(900, { animations: 1 }), "watching"],
    ["cap ends a busy page", tick(3000, { inflight: 1 }), "capped"],
    ["cancel caps", { kind: "cancelled", at: 10 }, "capped"],
  ])("%s", (_name, event, phase) => {
    expect(nextSettle(startSettle(0), event).phase as string).toBe(phase);
  });
  test("a finished phase absorbs ticks", () => {
    const done = nextSettle(startSettle(0), tick(500));
    expect(nextSettle(done, tick(600, { mutated: true }))).toBe(done);
  });
});

describe("settle", () => {
  const fake = () => {
    let now = 0;
    return { now: () => now, sleep: async (ms: number) => { now += ms; } };
  };
  test("settled when the page is quiet", async () => {
    const result = await settle({}, fake(), { mutated: () => false, inflight: () => 0, animations: () => 0, dispose() {} });
    expect(result.settled).toBe(true);
    expect(result.waitedMs).toBeGreaterThanOrEqual(500);
  });
  test("not settled at the cap", async () => {
    const result = await settle({}, fake(), { mutated: () => true, inflight: () => 0, animations: () => 0, dispose() {} });
    expect(result).toMatchObject({ settled: false });
    expect(result.waitedMs).toBeGreaterThanOrEqual(3000);
  });
});

describe("refusals", () => {
  const strict: ActionOptions = { strictLegacy: true };
  test.each<[string, string, BrowserDriverActionKind, string | undefined, ActionOptions | undefined, string, [number, number]?]>([
    ["disabled button", '<button id="t" disabled>x</button>', Kind.Click, undefined, strict, Code.NotEnabled],
    ["custom element", '<my-el id="t">x</my-el>', Kind.Click, undefined, strict, Code.UnsupportedKind],
    ["is= attribute", '<button id="t" is="x-b">x</button>', Kind.Click, undefined, strict, Code.UnsupportedKind],
    ["mailto link", '<a id="t" href="mailto:a@b.c">x</a>', Kind.Click, undefined, strict, Code.UnsupportedKind],
    ["download link", '<a id="t" href="http://localhost/f" download>x</a>', Kind.Click, undefined, strict, Code.UnsupportedKind],
    ["target _blank", '<a id="t" href="http://localhost/f" target="_blank">x</a>', Kind.Click, undefined, strict, Code.UnsupportedKind],
    ["javascript link, default engine", '<a id="t" href="javascript:void(0)">x</a>', Kind.Click, undefined, undefined, Code.UnsupportedKind],
    ["div click, legacy", '<div id="t">x</div>', Kind.Click, undefined, strict, Code.UnsupportedKind],
    ["readonly input", '<input id="t" readonly>', Kind.Type, "a", undefined, Code.NotEnabled],
    ["password input type", '<input id="t" type="password">', Kind.Type, "a", undefined, Code.UnsupportedKind],
    ["password input fill", '<input id="t" type="password">', Kind.Fill, "a", undefined, Code.UnsupportedKind],
    ["checkbox type", '<input id="t" type="checkbox">', Kind.Type, "a", undefined, Code.UnsupportedKind],
    ["email input, legacy", '<input id="t" type="email">', Kind.Type, "a", strict, Code.UnsupportedKind],
    ["text too long", '<input id="t">', Kind.Type, "a".repeat(4097), undefined, Code.InvalidRequest],
    ["hidden", '<button id="t" style="display:none">x</button>', Kind.Click, undefined, undefined, Code.NotVisible],
    ["offscreen, legacy", '<button id="t">x</button>', Kind.Click, undefined, strict, Code.NotVisible, [5000, 5000]],
    ["outside interior, legacy", '<button id="t">x</button>', Kind.Click, undefined, { strictLegacy: true, nativeInterior: [0.5, 0.5, 1, 1] }, Code.NotVisible],
    ["upload on a div", '<div id="t">x</div>', Kind.Upload, undefined, undefined, Code.UnsupportedKind],
  ])("%s", async (_name, markup, kind, text, options, code, at) => {
    const target = setup(markup, Array.isArray(at) ? at : undefined);
    const result = await run(target, kind, text === undefined ? {} : { text }, options);
    expect(result).toMatchObject({ status: "refused", code, mutated: false });
  });

  test("occluded names the covering element", async () => {
    const target = setup('<button id="t">x</button><div id="c" role="dialog" aria-label="Cookies"></div>');
    covers = [q("#c")];
    expect(await run(target, Kind.Click)).toMatchObject({ status: "refused", code: Code.Occluded, detail: "covered by dialog 'Cookies'" });
  });
  test("unknown ref is not_found", async () => {
    setup("<button id=t>x</button>");
    expect(await act({ kind: Kind.Click, ref: "f0e999", text: null, deadlineMs: 100, interior: null }, { refs, env })).toMatchObject({ status: "refused", code: Code.NotFound });
  });
  test("removed element is refused as stale", async () => {
    const target = setup("<button id=t>x</button>");
    const ref = refs.refFor(target);
    target.remove();
    expect(await act({ kind: Kind.Click, ref, text: null, deadlineMs: 100, interior: null }, { refs, env })).toMatchObject({ status: "refused", code: Code.Detached });
  });
  test("cancel before dispatch is refused as cancelled", async () => {
    const target = setup("<button id=t>x</button>");
    const result = await act({ kind: Kind.Click, ref: refs.refFor(target), text: null, deadlineMs: 100, interior: null }, { refs, env: { ...env, cancelled: () => true } });
    expect(result).toMatchObject({ status: "uncertain", code: Code.Cancelled });
  });
});

describe("actions", () => {
  test("click sends the pointer sequence in order", async () => {
    const target = setup('<button id="t">x</button>');
    const seen = record(target, ["pointerover", "mouseover", "pointerdown", "mousedown", "focus", "pointerup", "mouseup", "click"]);
    expect(await run(target, Kind.Click)).toEqual({ status: "ok", mutated: true });
    expect(seen).toEqual(["pointerover", "mouseover", "pointerdown", "mousedown", "focus", "pointerup", "mouseup", "click"]);
  });
  test("click lands at the interior point", async () => {
    const target = setup('<button id="t">x</button>');
    let at: number[] = [];
    target.addEventListener("click", (event) => { at = [(event as MouseEvent).clientX, (event as MouseEvent).clientY]; });
    await run(target, Kind.Click, { interior: { x: 0.2, y: 0.5 } });
    expect(at).toEqual([110, 110]);
  });
  test("hover does not click", async () => {
    const target = setup('<button id="t">x</button>');
    const seen = record(target, ["mouseover", "mousemove", "click"]);
    expect(await run(target, Kind.Hover)).toEqual({ status: "ok", mutated: false });
    expect(seen).toEqual(["mouseover", "mousemove"]);
  });
  test("fill uses the native setter, then input and change", async () => {
    const target = setup('<input id="t" value="old">') as HTMLInputElement;
    let ownWrites = 0;
    Object.defineProperty(target, "value", { configurable: true, get: () => HTMLInputElement.prototype.hasOwnProperty("value") ? "" : "", set: () => { ownWrites += 1; } });
    const seen = record(target, ["input", "change"]);
    expect(await run(target, Kind.Fill, { text: "new" })).toEqual({ status: "ok", mutated: true });
    expect(ownWrites).toBe(0);
    expect(seen).toEqual(["input", "change"]);
    delete (target as unknown as Record<string, unknown>).value;
    expect(target.value).toBe("new");
  });
  test("type emits key events per character at the selection", async () => {
    const target = setup('<input id="t" value="ab">') as HTMLInputElement;
    target.setSelectionRange(1, 1);
    const seen = record(target, ["keydown", "keypress", "beforeinput", "input", "keyup"]);
    expect(await run(target, Kind.Type, { text: "X" })).toEqual({ status: "ok", mutated: true });
    expect(target.value).toBe("aXb");
    expect(seen.slice(0, 5)).toEqual(["keydown", "keypress", "beforeinput", "input", "keyup"]);
    expect(seen).toHaveLength(5);
  });
  test("contenteditable uses execCommand when present", async () => {
    const target = setup('<div id="t" contenteditable="true">a</div>');
    const calls: unknown[][] = [];
    (document as unknown as Record<string, unknown>).execCommand = (...args: unknown[]) => { calls.push(args); return true; };
    await run(target, Kind.Fill, { text: "hello" });
    expect(calls).toEqual([["insertText", false, "hello"]] );
  });
  test("contenteditable falls back to input events", async () => {
    const target = setup('<div id="t" contenteditable="true">a</div>');
    const seen = record(target, ["beforeinput", "input"]);
    await run(target, Kind.Fill, { text: "hello" });
    expect(target.textContent).toBe("hello");
    expect(seen).toEqual(["beforeinput", "input"]);
  });
  test.each([["b", "second"], ["Third", "third"]])("select %s", async (wanted, expected) => {
    const target = setup('<select id="t"><option value="a">First</option><option value="b">Second</option><option value="third">Third</option></select>') as HTMLSelectElement;
    const seen = record(target, ["input", "change"]);
    const result = await run(target, Kind.Select, { text: wanted });
    expect(result).toEqual({ status: "ok", mutated: true });
    expect(target.value.toLowerCase()).toBe(expected === "second" ? "b" : expected);
    expect(seen).toEqual(["input", "change"]);
  });
  test("select with an unknown option is not_found", async () => {
    const target = setup('<select id="t"><option value="a">A</option></select>');
    expect(await run(target, Kind.Select, { text: "zzz" })).toMatchObject({ status: "refused", code: Code.NotFound });
  });
  test("check toggles once and is idempotent", async () => {
    const target = setup('<input id="t" type="checkbox">') as HTMLInputElement;
    expect(await run(target, Kind.Check)).toEqual({ status: "ok", mutated: true });
    expect(target.checked).toBe(true);
    expect(await run(target, Kind.Check)).toEqual({ status: "ok", mutated: false });
    expect(target.checked).toBe(true);
  });
  test("check refuses an element without a checked state", async () => {
    const target = setup('<button id="t">x</button>');
    expect(await run(target, Kind.Check)).toMatchObject({ status: "refused", code: Code.UnsupportedKind });
  });
  test("press Enter in a form field submits through the default button", async () => {
    const target = setup('<form><input id="t"><button type="submit">go</button></form>');
    let submitted = 0;
    q("form").addEventListener("submit", (event) => { event.preventDefault(); submitted += 1; });
    const seen = record(target, ["keydown", "keypress", "keyup"]);
    expect(await run(target, Kind.Press, { text: "Enter" })).toEqual({ status: "ok", mutated: true });
    expect(seen).toEqual(["keydown", "keypress", "keyup"]);
    expect(submitted).toBe(1);
  });
  test("press with an unknown key name is invalid_request", async () => {
    const target = setup('<input id="t">');
    expect(await run(target, Kind.Press, { text: "Banana" })).toMatchObject({ status: "refused", code: Code.InvalidRequest });
  });
  test("scroll brings the element into view without mutating", async () => {
    const target = setup('<div id="t">x</div>');
    let scrolled = 0;
    target.scrollIntoView = () => { scrolled += 1; };
    expect(await run(target, Kind.Scroll)).toEqual({ status: "ok", mutated: false });
    expect(scrolled).toBe(1);
  });
  test("drag needs a drop point and fires the drag sequence", async () => {
    const target = setup('<div id="t">x</div>');
    expect(await run(target, Kind.Drag)).toMatchObject({ status: "refused", code: Code.InvalidRequest });
    const seen = record(target, ["dragstart", "dragenter", "dragover", "drop", "dragend"]);
    expect(await run(target, Kind.Drag, { interior: { x: 0.9, y: 0.5 } })).toEqual({ status: "ok", mutated: true });
    expect(seen).toEqual(["dragstart", "dragenter", "dragover", "drop", "dragend"]);
  });
  test("focus focuses a focusable element", async () => {
    const target = setup('<input id="t">');
    expect(await run(target, Kind.Focus)).toEqual({ status: "ok", mutated: false });
    expect(document.activeElement).toBe(target);
  });
  test("upload builds Files through DataTransfer and fires change", async () => {
    const target = setup('<input id="t" type="file">') as HTMLInputElement;
    const seen = record(target, ["input", "change"]);
    const result = await run(target, Kind.Upload, {}, undefined, [{ name: "a.txt", type: "text/plain", bytesBase64: btoa("hello") }]);
    expect(result).toEqual({ status: "ok", mutated: true });
    expect(target.files?.[0]?.name).toBe("a.txt");
    expect(await target.files?.[0]?.text()).toBe("hello");
    expect(seen).toEqual(["input", "change"]);
  });
  test("upload over the size cap is invalid_request", async () => {
    const target = setup('<input id="t" type="file">');
    const big = "A".repeat(Math.ceil((UPLOAD_MAX_BYTES * 4) / 3) + 8);
    expect(await run(target, Kind.Upload, {}, undefined, [{ name: "b", type: "", bytesBase64: big }])).toMatchObject({ status: "refused", code: Code.InvalidRequest });
  });
  test("wait only settles", async () => {
    let settled = 0;
    const result = await act({ kind: Kind.Wait, ref: "f0e1", text: null, deadlineMs: 100, interior: null }, { refs, env, settle: async () => { settled += 1; return { settled: true, waitedMs: 1 }; } });
    expect(result).toEqual({ status: "ok", mutated: false });
    expect(settled).toBe(1);
  });
  test("a script error after dispatch is uncertain, mutated", async () => {
    const target = setup('<input id="t" type="file">');
    Object.defineProperty(target, "files", { set() { throw new Error("boom"); } });
    const result = await run(target, Kind.Upload, {}, undefined, [{ name: "a", type: "", bytesBase64: btoa("x") }]);
    expect(result).toEqual({ status: "uncertain", code: Code.OutcomeUnknown, mutated: true });
  });
  test("legacy revalidation: an element gone after the act is uncertain", async () => {
    const target = setup('<button id="t">x</button>');
    target.addEventListener("click", () => target.remove());
    expect(await run(target, Kind.Click, {}, { strictLegacy: true })).toEqual({ status: "uncertain", code: Code.OutcomeUnknown, mutated: true });
  });
});

