/**
 * Actions: `act(request, ctx)` performs one action on the element a ref names, inside the actionability loop, and answers `{ status, code?, mutated }`.
 * Synthetic events follow the browser's own order so framework handlers see what a person would cause. Nothing here is trusted input
 * (`isTrusted` is false); an engine with trusted input (`EngineCapability.TrustedInput`) does not need this module for pointer and key actions.
 *
 * Kinds: click (pointerover/enter, mouseover/enter, pointerdown, mousedown, focus, pointerup, mouseup, click at the element centre or `interior`),
 * hover, type (per character keydown, keypress, beforeinput, native insert, input, keyup, honouring the selection), fill (native value setter from the
 * prototype, so a React-controlled input notices, then input and change; clears first), contenteditable (focus + `execCommand("insertText")`, else input
 * events), select (option by value, else by label), check (a click only when the state differs), press (a key name, optionally with modifiers; Enter
 * submits the form through its default button, Space clicks buttons and checkboxes, Tab moves focus), scroll, drag, upload, focus, wait (settle only).
 *
 * Limits of the wire contract (the request has no second ref and no scroll text): `interior` is a point as fractions (0..1) of the element box:
 * where a click lands; for `scroll` the fraction of the scrollable range of the element (else the element is scrolled into view); for `drag` the drop
 * point inside the same element (a drag to another element needs a contract change). Password and file inputs are never typed or filled
 * (`unsupported_kind`, as on the CDP path). File bytes arrive in `ctx.files`, not in the request.
 *
 * A result is `refused` when nothing was dispatched, `uncertain` (mutated true) when the script threw after dispatch or, with `strictLegacy`, when the element
 * no longer passes after the act (a normal click may remove its own element, so the default engine does not revalidate).
 *
 * Exports: `UPLOAD_MAX_BYTES`, `UploadFile`, `ActContext`, `act`.
 */
import { BrowserDriverActionKind, BrowserDriverResultCode } from "@agent-harness/protocol/BrowserDriverCodes";
import type { BrowserDriverActRequest } from "@agent-harness/protocol/BrowserDriverScript";
import { failure, inputType, pointIn, REAL_ACTION_ENV, runActionability, success, type ActionEnv, type ActionOptions, type ActResult } from "./Actionability";
import { control, isConnected, localName } from "./Primordials";
import { RefPhase, type RefTable } from "./Refs";
import { settle as realSettle, type SettleResult } from "./Settle";
import { checkedState } from "./States";
import { elementRect, hitTarget, isVisible, type Rect } from "./Visibility";

export const UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
export interface UploadFile { readonly name: string; readonly type: string; readonly bytesBase64: string }
export interface ActContext {
  readonly refs: RefTable;
  readonly env?: ActionEnv;
  readonly options?: ActionOptions;
  readonly files?: readonly UploadFile[];
  /** `wait` calls this; the page's own settle by default. */
  readonly settle?: () => Promise<SettleResult>;
}

const apply = Reflect.apply;
const focusFn = typeof HTMLElement === "undefined" ? undefined : HTMLElement.prototype.focus;
const K = BrowserDriverActionKind;

/** The element's own `dispatchEvent` (not a captured primordial: DOM emulations implement activation behaviour such as checkbox toggling in subclass overrides, and the page sees every event anyway). */
const fire = (target: EventTarget, event: Event): boolean => target.dispatchEvent(event);
const focusElement = (element: Element): void => {
  if (focusFn !== undefined) apply(focusFn, element, []);
};
const BUBBLE_FREE = new Set(["pointerenter", "mouseenter"]);

function pointerEvent(type: string, point: { x: number; y: number }, extra: MouseEventInit = {}): Event {
  const Ctor = type.startsWith("pointer") && typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
  return new Ctor(type, { bubbles: !BUBBLE_FREE.has(type), cancelable: !BUBBLE_FREE.has(type), composed: true, clientX: point.x, clientY: point.y, button: 0, detail: type === "click" ? 1 : 0, ...extra });
}
const fireMouse = (target: EventTarget, type: string, point: { x: number; y: number }, extra?: MouseEventInit): boolean => fire(target, pointerEvent(type, point, extra));

const HOVER_EVENTS = ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"] as const;
function hover(element: Element, point: { x: number; y: number }): void {
  for (const type of HOVER_EVENTS) fireMouse(element, type, point);
}
function clickSequence(element: Element, point: { x: number; y: number }): void {
  for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter"]) fireMouse(element, type, point);
  fireMouse(element, "pointerdown", point, { buttons: 1 });
  fireMouse(element, "mousedown", point, { buttons: 1 });
  focusElement(element);
  fireMouse(element, "pointerup", point);
  fireMouse(element, "mouseup", point);
  fireMouse(element, "click", point);
}

const KEY_CODES: Readonly<Record<string, number>> = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, " ": 32 };
const MODIFIERS = ["Control", "Shift", "Alt", "Meta"] as const;
interface Key { readonly key: string; readonly init: KeyboardEventInit }

function parseKey(text: string): Key | null {
  const parts = text === "+" ? ["+"] : text.split("+");
  const name = parts.pop() ?? "";
  const mods = parts.filter((part) => (MODIFIERS as readonly string[]).includes(part));
  const key = name === "Space" ? " " : name;
  if (mods.length !== parts.length || (key.length !== 1 && !(key in KEY_CODES))) return null;
  const code = KEY_CODES[key];
  return { key, init: { key, code: key.length === 1 && key !== " " ? `Key${key.toUpperCase()}` : key === " " ? "Space" : key, ...(code === undefined ? {} : { keyCode: code, which: code }), ctrlKey: mods.includes("Control"), shiftKey: mods.includes("Shift"), altKey: mods.includes("Alt"), metaKey: mods.includes("Meta"), bubbles: true, cancelable: true, composed: true } };
}
const keyEvent = (type: string, init: KeyboardEventInit): KeyboardEvent => new KeyboardEvent(type, init);

const nativeProto = (element: Element): typeof HTMLInputElement.prototype | typeof HTMLTextAreaElement.prototype => (localName(element) === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype);
function setValue(element: Element, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(nativeProto(element), "value")?.set;
  if (setter === undefined) (element as HTMLInputElement).value = value;
  else apply(setter, element, [value]);
}
const inputEvent = (type: string, data: string | null, inputType: string, cancelable = false): Event => new InputEvent(type, { bubbles: true, cancelable, composed: true, inputType, data });
const plainEvent = (type: string): Event => new Event(type, { bubbles: true, composed: true });
const isEditingHost = (element: Element): boolean => localName(element) !== "input" && localName(element) !== "textarea";

/** Rich editors: `execCommand("insertText")` keeps the editor's own undo stack and framework handlers; without it, beforeinput + textContent + input. */
function insertRich(element: HTMLElement, text: string, replace: boolean): void {
  focusElement(element);
  const selection = element.ownerDocument.defaultView?.getSelection();
  if (selection) {
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(element);
    if (!replace) range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  const exec = (element.ownerDocument as { execCommand?: (command: string, ui?: boolean, value?: string) => boolean }).execCommand;
  if (typeof exec === "function" && apply(exec, element.ownerDocument, text === "" ? ["delete"] : ["insertText", false, text])) return;
  if (!fire(element, inputEvent("beforeinput", text, "insertText", true))) return;
  element.textContent = replace ? text : (element.textContent ?? "") + text;
  fire(element, inputEvent("input", text, "insertText"));
}

function typeChars(element: Element, text: string): void {
  if (isEditingHost(element)) return insertRich(element as HTMLElement, text, false);
  focusElement(element);
  const field = element as HTMLInputElement;
  for (const char of text) {
    const init: KeyboardEventInit = { key: char, code: "", bubbles: true, cancelable: true, composed: true };
    const proceed = fire(element, keyEvent("keydown", init)) && fire(element, keyEvent("keypress", init));
    if (proceed && fire(element, inputEvent("beforeinput", char, "insertText", true))) {
      const before = control<string>(element, "value") ?? "";
      const start = control<number | null>(element, "selectionStart") ?? before.length;
      const end = control<number | null>(element, "selectionEnd") ?? before.length;
      const setRange = Object.getOwnPropertyDescriptor(nativeProto(element), "setRangeText")?.value as ((...args: unknown[]) => void) | undefined;
      try {
        if (setRange === undefined) throw new Error("no setRangeText");
        apply(setRange, field, [char, start, end, "end"]);
      } catch {
        // Input types without a selection (email, number): replace the value as a whole.
        setValue(element, before.slice(0, start) + char + before.slice(end));
      }
      fire(element, inputEvent("input", char, "insertText"));
    }
    fire(element, keyEvent("keyup", init));
  }
}

function fillValue(element: Element, text: string): void {
  if (isEditingHost(element)) return insertRich(element as HTMLElement, text, true);
  focusElement(element);
  setValue(element, text);
  fire(element, inputEvent("input", text, "insertText"));
  fire(element, plainEvent("change"));
}

function selectOption(element: Element, wanted: string): ActResult {
  const select = element as HTMLSelectElement;
  const options = Array.from(select.options);
  const option = options.find((candidate) => candidate.value === wanted) ?? options.find((candidate) => (candidate.label || candidate.text).trim() === wanted.trim());
  if (option === undefined) return failure(BrowserDriverResultCode.NotFound);
  if (option.disabled) return failure(BrowserDriverResultCode.NotEnabled);
  focusElement(element);
  option.selected = true;
  fire(element, plainEvent("input"));
  fire(element, plainEvent("change"));
  return success(true);
}

const FOCUSABLE = "a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]";
function moveFocus(from: Element, backwards: boolean): void {
  const list = Array.from(from.ownerDocument.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((candidate) => !(candidate as HTMLInputElement).disabled && candidate.getAttribute("tabindex") !== "-1" && isVisible(candidate));
  const index = list.indexOf(from as HTMLElement);
  const next = list[(index + (backwards ? -1 : 1) + list.length) % list.length];
  if (next !== undefined) focusElement(next);
}

function submitForm(element: Element): void {
  const form = (element as HTMLInputElement).form;
  if (form === null || form === undefined) return;
  const button = form.querySelector<HTMLElement>("button:not([type]), button[type=submit], input[type=submit]");
  if (button !== null) button.click();
  else if (typeof form.requestSubmit === "function") form.requestSubmit();
  else fire(form, new Event("submit", { bubbles: true, cancelable: true }));
}

function press(element: Element, text: string): ActResult {
  const key = parseKey(text);
  if (key === null) return failure(BrowserDriverResultCode.InvalidRequest);
  const target = element.ownerDocument.activeElement && element.contains(element.ownerDocument.activeElement) ? element.ownerDocument.activeElement : element;
  if (target === element) focusElement(element);
  const down = fire(target, keyEvent("keydown", key.init));
  const printable = key.key.length === 1 || key.key === "Enter";
  const pressed = down && printable ? fire(target, keyEvent("keypress", key.init)) : down;
  if (pressed) {
    const tag = localName(target);
    const textual = tag === "textarea" || (tag === "input" && !["button", "submit", "checkbox", "radio", "reset", "image"].includes(inputType(target)));
    if (key.key === "Enter") {
      if (tag === "textarea") typeChars(target, "\n");
      else if (tag === "input" && textual) submitForm(target);
      else if (tag === "button" || tag === "a" || tag === "summary") (target as HTMLElement).click();
    } else if (key.key === "Tab") moveFocus(target, key.init.shiftKey === true);
    else if (key.key.length === 1 && key.key !== " " && textual && !key.init.ctrlKey && !key.init.metaKey) typeChars(target, key.key);
  }
  fire(target, keyEvent("keyup", key.init));
  if (pressed && key.key === " ") {
    const tag = localName(target);
    if (tag === "button" || (tag === "input" && ["button", "submit", "checkbox", "radio", "reset"].includes(inputType(target)))) (target as HTMLElement).click();
  }
  return success(true);
}

function scroll(element: Element, request: BrowserDriverActRequest): ActResult {
  const box = element as HTMLElement;
  const range = { y: box.scrollHeight - box.clientHeight, x: box.scrollWidth - box.clientWidth };
  if (request.interior !== null && (range.y > 0 || range.x > 0)) {
    box.scrollTo?.({ left: range.x * Math.min(1, Math.max(0, request.interior.x)), top: range.y * Math.min(1, Math.max(0, request.interior.y)) });
  } else box.scrollIntoView?.({ block: "center", inline: "center" });
  return success(false);
}

function drag(element: Element, request: BrowserDriverActRequest): ActResult {
  if (request.interior === null) return failure(BrowserDriverResultCode.InvalidRequest);
  const rect: Rect = elementRect(element);
  const from = pointIn(rect, null);
  const to = pointIn(rect, request.interior);
  const dropTarget = hitTarget(element, to.x, to.y) ?? element;
  const transfer = typeof DataTransfer === "function" ? new DataTransfer() : null;
  const dragEvent = (type: string, point: { x: number; y: number }): Event => {
    const event = pointerEvent(type, point);
    if (transfer !== null) Object.defineProperty(event, "dataTransfer", { value: transfer });
    return event;
  };
  fireMouse(element, "pointerdown", from, { buttons: 1 });
  fireMouse(element, "mousedown", from, { buttons: 1 });
  fire(element, dragEvent("dragstart", from));
  fireMouse(dropTarget, "pointermove", to, { buttons: 1 });
  fireMouse(dropTarget, "mousemove", to, { buttons: 1 });
  fire(dropTarget, dragEvent("dragenter", to));
  fire(dropTarget, dragEvent("dragover", to));
  fire(dropTarget, dragEvent("drop", to));
  fire(element, dragEvent("dragend", to));
  fireMouse(dropTarget, "pointerup", to);
  fireMouse(dropTarget, "mouseup", to);
  return success(true);
}

const base64Bytes = (data: string): number => Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
function upload(element: Element, files: readonly UploadFile[] | undefined): ActResult {
  if (files === undefined || files.length === 0) return failure(BrowserDriverResultCode.InvalidRequest);
  if (files.reduce((sum, file) => sum + base64Bytes(file.bytesBase64), 0) > UPLOAD_MAX_BYTES) return failure(BrowserDriverResultCode.InvalidRequest);
  if (files.length > 1 && control<boolean>(element, "multiple") !== true) return failure(BrowserDriverResultCode.InvalidRequest);
  if (typeof DataTransfer !== "function") return failure(BrowserDriverResultCode.UnsupportedKind);
  const transfer = new DataTransfer();
  for (const file of files) {
    const bytes = Uint8Array.from(atob(file.bytesBase64), (char) => char.charCodeAt(0));
    transfer.items.add(new File([bytes], file.name, { type: file.type }));
  }
  (element as HTMLInputElement).files = transfer.files;
  fire(element, plainEvent("input"));
  fire(element, plainEvent("change"));
  return success(true);
}

function check(element: Element, point: { x: number; y: number }): ActResult {
  const state = checkedState(element);
  if (state === null) return failure(BrowserDriverResultCode.UnsupportedKind);
  if (state === true) return success(false);
  clickSequence(element, point);
  if (localName(element) === "input" && checkedState(element) !== true) return failure(BrowserDriverResultCode.OutcomeUnknown, true);
  return success(true);
}

function dispatch(element: Element, request: BrowserDriverActRequest, ctx: ActContext): ActResult {
  const text = request.text ?? "";
  const point = pointIn(elementRect(element), request.interior);
  switch (request.kind) {
    case K.Click: clickSequence(element, point); return success(true);
    case K.Hover: hover(element, point); return success(false);
    case K.Type: typeChars(element, text); return success(true);
    case K.Fill: fillValue(element, text); return success(true);
    case K.Select: return selectOption(element, text);
    case K.Check: return check(element, point);
    case K.Press: return press(element, text);
    case K.Scroll: return scroll(element, request);
    case K.Drag: return drag(element, request);
    case K.Upload: return upload(element, ctx.files);
    case K.Focus: focusElement(element); return element.ownerDocument.activeElement === element ? success(false) : failure(BrowserDriverResultCode.UnsupportedKind);
    case K.Wait: return success(false);
  }
}

export async function act(request: BrowserDriverActRequest, ctx: ActContext): Promise<ActResult> {
  const env = ctx.env ?? REAL_ACTION_ENV;
  if (request.kind === K.Wait) {
    await (ctx.settle ?? (() => realSettle()))();
    return success(false);
  }
  const resolved = ctx.refs.resolveRef(request.ref);
  if (resolved.kind === RefPhase.Stale) return failure(resolved.code);
  const element = resolved.element;
  const deadlineAt = env.now() + request.deadlineMs;
  const refused = await runActionability(element, request, deadlineAt, env, ctx.options);
  if (refused !== null) return refused;
  let result: ActResult;
  try {
    result = dispatch(element, request, ctx);
  } catch {
    return failure(BrowserDriverResultCode.OutcomeUnknown, true);
  }
  if (ctx.options?.strictLegacy === true && result.status === "ok" && (!isConnected(element) || !isVisible(element))) return failure(BrowserDriverResultCode.OutcomeUnknown, true);
  return result;
}
