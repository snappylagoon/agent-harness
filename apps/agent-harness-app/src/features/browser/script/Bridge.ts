/**
 * Bridge: the one door into the page. A command comes in as `{ nonce, requestId, frameId, command, payload }` and a reply goes out as
 * `{ nonce, requestId, frameId, ok: true, result }` or `{ nonce, requestId, frameId, ok: false, fault: { code, message } }`, all JSON-serialisable
 * (payloads and results use snake_case, like the rest of the wire). The host calls `window[Symbol.for("agent-harness.driver")].handle(command)`
 * through the engine's evaluate and reads one JSON string (`handleJson`).
 *
 * Nonce: the host's init script sets `window.__driverInit = { nonce }` before the page runs; `installDriver` reads it once and deletes it, so the page
 * never sees it. There is no trust-on-first-use: a window with no init value installs inert (every message is dropped). A command with a missing
 * or wrong nonce is dropped silently (`handle` answers `null`, a message gets no reply). The nonce is never the fence nonce.
 *
 * Frames (cross-origin safe): a child frame posts `frame_hello` (no secret) to its parent. The top frame accepts it only from a window whose `parent` is
 * itself, creates a `MessageChannel` and posts `hello` with the nonce and one port to that child; the child accepts it only from its own parent and
 * a matching nonce. From then on commands and replies travel over the private port, so the embedding page (possibly another origin) can neither
 * read a child's content nor forge a command. A command for another `frameId` is forwarded over its port; an unknown frame is `invalid_request`.
 *
 * Navigation: `pagehide` invalidates every ref (Bootstrap) and closes the ports. Page messages are untrusted: event data is read through own
 * data properties only, validated by hand, and a malformed request is `invalid_request`.
 *
 * Exports: `BridgeCommandEnvelope`, `BridgeReply`, `BridgeFault`, `DriverHandle`, `installDriver`, `validateSnapshotPayload`, `validateActPayload`,
 * `validateReadPayload`, `validateGrepPayload`, `validateSettlePayload`.
 */
import {
  BROWSER_DRIVER_BRIDGE_VERSION, BROWSER_DRIVER_GLOBAL_KEY, BROWSER_DRIVER_INIT_GLOBAL, BROWSER_DRIVER_LIMITS, BROWSER_DRIVER_TEXT_KINDS, BROWSER_DRIVER_TEXT_MAX_CHARS,
  BrowserDriverActionKind, BrowserDriverCommand, BrowserDriverResultCode, BrowserDriverStatus,
} from "@agent-harness/protocol/BrowserDriverCodes";
import type { BrowserDriverActRequest, BrowserDriverSnapshotRequest } from "@agent-harness/protocol/BrowserDriverScript";
import { act, type UploadFile } from "./Actions";
import { bootstrap, type DriverContext } from "./Bootstrap";
import { grep, read, type GrepRequest, type ReadRequest } from "./Extract";
import { settle, type SettleOptions } from "./Settle";
import { snapshot } from "./Snapshot";

export interface BridgeCommandEnvelope { readonly nonce: string; readonly requestId: string; readonly frameId: string; readonly command: string; readonly payload?: unknown }
export interface BridgeFault { readonly code: BrowserDriverResultCode; readonly message: string }
export type BridgeReply =
  | { readonly nonce: string; readonly requestId: string; readonly frameId: string; readonly ok: true; readonly result: unknown }
  | { readonly nonce: string; readonly requestId: string; readonly frameId: string; readonly ok: false; readonly fault: BridgeFault };
export interface DriverHandle {
  /** The reply, or `null` when the nonce is missing or wrong (the command is dropped silently). */
  handle(command: unknown): Promise<BridgeReply | null>;
  /** `handle` for a JSON string in and out (`"null"` for a dropped command): the one string the host reads. */
  handleJson(text: string): Promise<string>;
}

const FORWARD_TIMEOUT_MS = 10_000;
const REQUEST_ID_LIMIT = 128;
const REF_PATTERN = /^[^\x00-\x20\x7f]{1,256}$/;
const FRAME_ID_PATTERN = /^f\d{1,9}$/;
const FLAGS_PATTERN = /^[dgimsuvy]*$/;
const GREP_PATTERN_LIMIT = 1000;
const READ_CHARS_LIMIT = 200_000;
const FILE_LIMIT = 16;

type Rec = Record<string, unknown>;
const isRecord = (value: unknown): value is Rec => typeof value === "object" && value !== null && !Array.isArray(value);
/** An own data property only: an accessor or an inherited value on a page-built object is ignored, never invoked. */
function own(source: Rec, key: string): unknown {
  const found = Object.getOwnPropertyDescriptor(source, key);
  return found !== undefined && "value" in found ? found.value : undefined;
}
const isInt = (value: unknown, min: number, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
const isRef = (value: unknown): value is string => typeof value === "string" && REF_PATTERN.test(value);
const orNull = (value: unknown): unknown => (value === undefined ? null : value);

type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };
const bad = { ok: false } as const;
const good = <T>(value: T): Checked<T> => ({ ok: true, value });

export function validateSnapshotPayload(payload: unknown): Checked<BrowserDriverSnapshotRequest> {
  if (!isRecord(payload)) return bad;
  const maxNodes = own(payload, "max_nodes");
  const maxTextChars = own(payload, "max_text_chars");
  const interactiveOnly = own(payload, "interactive_only");
  const scopeRef = orNull(own(payload, "scope_ref"));
  if (!isInt(maxNodes, 1, BROWSER_DRIVER_LIMITS.snapshotNodes) || !isInt(maxTextChars, 1, BROWSER_DRIVER_LIMITS.snapshotTextChars) || typeof interactiveOnly !== "boolean") return bad;
  if (scopeRef !== null && !isRef(scopeRef)) return bad;
  return good({ maxNodes, maxTextChars, interactiveOnly, scopeRef });
}

const KINDS: ReadonlySet<string> = new Set(Object.values(BrowserDriverActionKind));

function validateFiles(value: unknown): Checked<UploadFile[]> {
  if (!Array.isArray(value) || value.length > FILE_LIMIT) return bad;
  const files: UploadFile[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return bad;
    const name = own(entry, "name");
    const type = own(entry, "type");
    const bytes = own(entry, "bytes_base64");
    if (typeof name !== "string" || typeof type !== "string" || typeof bytes !== "string") return bad;
    files.push({ name, type, bytesBase64: bytes });
  }
  return good(files);
}

/** The act request and the optional upload bytes (`files`: `{ name, type, bytes_base64 }`). */
export function validateActPayload(payload: unknown): Checked<{ request: BrowserDriverActRequest; files: UploadFile[] | undefined }> {
  if (!isRecord(payload)) return bad;
  const kind = own(payload, "kind");
  const ref = own(payload, "ref");
  const text = orNull(own(payload, "text"));
  const deadlineMs = own(payload, "deadline_ms");
  const interior = orNull(own(payload, "interior"));
  if (typeof kind !== "string" || !KINDS.has(kind) || !isRef(ref) || !isInt(deadlineMs, 1, BROWSER_DRIVER_LIMITS.actionDurationMs)) return bad;
  const typedKind = kind as BrowserDriverActionKind;
  if (BROWSER_DRIVER_TEXT_KINDS.includes(typedKind) !== (text !== null)) return bad;
  if (text !== null && (typeof text !== "string" || text.length > BROWSER_DRIVER_TEXT_MAX_CHARS || !text.isWellFormed())) return bad;
  let point: { x: number; y: number } | null = null;
  if (interior !== null) {
    if (!isRecord(interior)) return bad;
    const x = own(interior, "x");
    const y = own(interior, "y");
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return bad;
    point = { x, y };
  }
  const rawFiles = own(payload, "files");
  let files: UploadFile[] | undefined;
  if (rawFiles !== undefined && rawFiles !== null) {
    const checked = validateFiles(rawFiles);
    if (!checked.ok) return bad;
    files = checked.value;
  }
  return good({ request: { kind: typedKind, ref, text: text as string | null, deadlineMs, interior: point }, files });
}

export function validateReadPayload(payload: unknown): Checked<ReadRequest> {
  if (!isRecord(payload)) return bad;
  const maxChars = own(payload, "max_chars");
  const scopeRef = orNull(own(payload, "scope_ref"));
  if (!isInt(maxChars, 1, READ_CHARS_LIMIT) || (scopeRef !== null && !isRef(scopeRef))) return bad;
  return good({ maxChars, scopeRef });
}

export function validateGrepPayload(payload: unknown): Checked<GrepRequest> {
  if (!isRecord(payload)) return bad;
  const pattern = own(payload, "pattern");
  const flags = own(payload, "flags") ?? "";
  const context = own(payload, "context") ?? 0;
  const maxMatches = own(payload, "max_matches");
  if (typeof pattern !== "string" || pattern === "" || pattern.length > GREP_PATTERN_LIMIT || typeof flags !== "string" || !FLAGS_PATTERN.test(flags)) return bad;
  if (!isInt(context, 0, 20) || !isInt(maxMatches, 1, 500)) return bad;
  return good({ pattern, flags, context, maxMatches });
}

export function validateSettlePayload(payload: unknown): Checked<SettleOptions> {
  if (payload === undefined || payload === null) return good({});
  if (!isRecord(payload)) return bad;
  const out: { quietMs?: number; networkQuietMs?: number; capMs?: number } = {};
  for (const [wire, key] of [["quiet_ms", "quietMs"], ["network_quiet_ms", "networkQuietMs"], ["cap_ms", "capMs"]] as const) {
    const value = own(payload, wire);
    if (value === undefined) continue;
    if (!isInt(value, 0, BROWSER_DRIVER_LIMITS.actionDurationMs)) return bad;
    out[key] = value;
  }
  return good(out);
}

const sameText = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
};

/** The reply fields of `result` in snake_case; a refusal or uncertain outcome (`status`) passes unchanged, without the script-only `detail`. */
function wireResult(result: unknown): unknown {
  if (!isRecord(result)) return result;
  if ("status" in result) return { status: result.status, ...(result.status === BrowserDriverStatus.Ok ? {} : { code: result.code }), mutated: result.mutated };
  return Object.fromEntries(Object.entries(result).map(([key, value]) => [key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`), value]));
}

interface Child { readonly port: MessagePort; readonly pending: Map<string, (reply: BridgeReply | null) => void> }

function installed(win: Window): DriverHandle | undefined {
  return (win as unknown as Record<symbol, DriverHandle | undefined>)[Symbol.for(BROWSER_DRIVER_GLOBAL_KEY)];
}

/** Install the bridge on `win` (once: a second call returns the first handle). `options.nonce` is for tests; the host uses `window.__driverInit`. */
export function installDriver(win: Window = window, options: { readonly nonce?: string } = {}): DriverHandle {
  const existing = installed(win);
  if (existing !== undefined) return existing;
  const holder = win as unknown as Record<string, unknown>;
  const init = holder[BROWSER_DRIVER_INIT_GLOBAL];
  delete holder[BROWSER_DRIVER_INIT_GLOBAL];
  const initial = options.nonce ?? (isRecord(init) && typeof own(init, "nonce") === "string" ? (own(init, "nonce") as string) : "");
  let nonce = initial;
  const ctx: DriverContext = bootstrap(win);
  const children = new Map<string, Child>();

  const reply = (requestId: string, frameId: string, outcome: { ok: true; result: unknown } | { ok: false; fault: BridgeFault }): BridgeReply => ({ nonce, requestId, frameId, ...outcome }) as BridgeReply;
  const fault = (requestId: string, frameId: string, code: BrowserDriverResultCode, message: string): BridgeReply => reply(requestId, frameId, { ok: false, fault: { code, message } });

  async function run(command: string, payload: unknown, requestId: string): Promise<BridgeReply> {
    const done = (result: unknown): BridgeReply => reply(requestId, ctx.frameId, { ok: true, result });
    const invalid = (): BridgeReply => fault(requestId, ctx.frameId, BrowserDriverResultCode.InvalidRequest, `invalid ${command} request`);
    try {
      switch (command) {
        case BrowserDriverCommand.Hello:
          return done({ version: BROWSER_DRIVER_BRIDGE_VERSION, frame_id: ctx.frameId, document_id: ctx.documentId, is_top: ctx.isTop });
        case BrowserDriverCommand.Snapshot: {
          const checked = validateSnapshotPayload(payload);
          return checked.ok ? done(wireResult(snapshot(checked.value, ctx))) : invalid();
        }
        case BrowserDriverCommand.Act: {
          const checked = validateActPayload(payload);
          return checked.ok ? done(wireResult(await act(checked.value.request, { refs: ctx.refs, ...(checked.value.files === undefined ? {} : { files: checked.value.files }) }))) : invalid();
        }
        case BrowserDriverCommand.Read: {
          const checked = validateReadPayload(payload);
          return checked.ok ? done(wireResult(read(checked.value, ctx))) : invalid();
        }
        case BrowserDriverCommand.Grep: {
          const checked = validateGrepPayload(payload);
          return checked.ok ? done(wireResult(grep(checked.value, ctx))) : invalid();
        }
        case BrowserDriverCommand.Settle: {
          const checked = validateSettlePayload(payload);
          return checked.ok ? done(wireResult(await settle(checked.value))) : invalid();
        }
        default:
          return invalid();
      }
    } catch {
      return fault(requestId, ctx.frameId, BrowserDriverResultCode.OutcomeUnknown, `${command} failed inside the page`);
    }
  }

  /** `value` as an authenticated envelope, or null (dropped). The envelope is read through own data properties only. */
  function authenticate(value: unknown): { requestId: string; frameId: string; command: string; payload: unknown } | null {
    if (nonce === "" || !isRecord(value)) return null;
    const given = own(value, "nonce");
    if (typeof given !== "string" || !sameText(given, nonce)) return null;
    const requestId = own(value, "requestId");
    const frameId = own(value, "frameId");
    const command = own(value, "command");
    if (typeof requestId !== "string" || requestId === "" || requestId.length > REQUEST_ID_LIMIT || typeof frameId !== "string" || typeof command !== "string") return null;
    return { requestId, frameId, command, payload: own(value, "payload") };
  }

  function forward(child: Child, envelope: { requestId: string; frameId: string; command: string; payload: unknown }): Promise<BridgeReply> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.pending.delete(envelope.requestId);
        resolve(fault(envelope.requestId, envelope.frameId, BrowserDriverResultCode.Timeout, "the frame did not answer"));
      }, FORWARD_TIMEOUT_MS);
      child.pending.set(envelope.requestId, (answer) => {
        clearTimeout(timer);
        resolve(answer ?? fault(envelope.requestId, envelope.frameId, BrowserDriverResultCode.OutcomeUnknown, "the frame answered with an invalid reply"));
      });
      child.port.postMessage({ nonce, requestId: envelope.requestId, frameId: envelope.frameId, command: envelope.command, payload: envelope.payload });
    });
  }

  const handle = async (command: unknown): Promise<BridgeReply | null> => {
    const envelope = authenticate(command);
    if (envelope === null) return null;
    if (envelope.frameId === ctx.frameId) return run(envelope.command, envelope.payload, envelope.requestId);
    const child = ctx.isTop ? children.get(envelope.frameId) : undefined;
    return child === undefined ? fault(envelope.requestId, envelope.frameId, BrowserDriverResultCode.InvalidRequest, "unknown frame") : forward(child, envelope);
  };

  const handleJson = async (text: string): Promise<string> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return "null";
    }
    return JSON.stringify(await handle(parsed));
  };

  const handleObject: DriverHandle = Object.freeze({ handle, handleJson });
  Object.defineProperty(win, Symbol.for(BROWSER_DRIVER_GLOBAL_KEY), { value: handleObject, enumerable: false, configurable: false, writable: false });

  /** The top frame: a child announces itself; it gets a private channel. A child accepts the channel only from its own parent. */
  function onMessage(event: MessageEvent): void {
    const data: unknown = event.data;
    if (!isRecord(data)) return;
    const command = own(data, "command");
    if (ctx.isTop && command === BrowserDriverCommand.FrameHello) return acceptChild(event, data);
    if (!ctx.isTop && command === BrowserDriverCommand.Hello) return acceptChannel(event, data);
  }

  function acceptChild(event: MessageEvent, data: Rec): void {
    const frameId = own(data, "frameId");
    const source = event.source as Window | null;
    if (nonce === "" || typeof frameId !== "string" || !FRAME_ID_PATTERN.test(frameId) || frameId === ctx.frameId || children.has(frameId) || source === null || source === win) return;
    try {
      if (source.parent !== win) return;
    } catch {
      return;
    }
    const channel = new MessageChannel();
    const child: Child = { port: channel.port1, pending: new Map() };
    channel.port1.onmessage = (message: MessageEvent): void => {
      const answer = message.data;
      const requestId = isRecord(answer) ? own(answer, "requestId") : undefined;
      const waiting = typeof requestId === "string" ? child.pending.get(requestId) : undefined;
      if (waiting === undefined || typeof requestId !== "string") return;
      child.pending.delete(requestId);
      const given = isRecord(answer) ? own(answer, "nonce") : undefined;
      waiting(typeof given === "string" && sameText(given, nonce) && own(answer as Rec, "frameId") === frameId ? (answer as BridgeReply) : null);
    };
    children.set(frameId, child);
    source.postMessage({ nonce, requestId: "hello", frameId, command: BrowserDriverCommand.Hello, payload: null }, event.origin === "null" ? "*" : event.origin, [channel.port2]);
  }

  function acceptChannel(event: MessageEvent, data: Rec): void {
    const port = event.ports[0];
    const envelope = authenticate(data);
    if (envelope === null || port === undefined || event.source === null || event.source !== win.parent || envelope.frameId !== ctx.frameId) return;
    port.onmessage = (message: MessageEvent): void => {
      const inner = authenticate(message.data);
      if (inner === null || inner.frameId !== ctx.frameId) return;
      void run(inner.command, inner.payload, inner.requestId).then((answer) => port.postMessage(answer));
    };
  }

  win.addEventListener("message", onMessage);
  win.addEventListener("pagehide", () => {
    for (const child of children.values()) child.port.close();
    children.clear();
  });
  if (!ctx.isTop) win.parent.postMessage({ requestId: "hello", frameId: ctx.frameId, command: BrowserDriverCommand.FrameHello }, "*");
  return handleObject;
}
