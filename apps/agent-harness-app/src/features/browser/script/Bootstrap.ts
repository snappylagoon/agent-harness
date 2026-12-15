/**
 * Bootstrap: one driver context per document, created once however many times the script is injected. A new document (navigation) has a new
 * window object, so it gets a new context with a new `documentId` and an empty ref table; `pagehide` also invalidates the old table.
 *
 * Exports: `DRIVER_KEY`, `DriverContext`, `BootstrapOptions`, `isTopFrame(win)`, `bootstrap(win?, options?)`.
 */
import { createRefTable, type RefTable } from "./Refs";
import { randomHex } from "./Primordials";

export const DRIVER_KEY = Symbol.for("agent-harness.browser-driver");

export interface DriverContext {
  /** Random per document; a result carrying another id belongs to a page that is gone. */
  readonly documentId: string;
  /** `f<frameNumber>`, the prefix of every ref minted in this frame. */
  readonly frameId: string;
  readonly isTop: boolean;
  /** The fence nonce when the host fixed one for the session; each `fenceUntrusted` call makes its own otherwise. */
  readonly nonce?: string;
  readonly refs: RefTable;
}

export interface BootstrapOptions { readonly frameNumber?: number; readonly nonce?: string }

const DOCUMENT_ID_BYTES = 8;
const FRAME_NUMBER_RANGE = 1_000_000;

export function isTopFrame(win: Window): boolean {
  try {
    return win.top === win;
  } catch {
    return false;
  }
}

/** The context of this window: created on the first call (the options apply then), the same object afterwards. */
export function bootstrap(win: Window = window, options: BootstrapOptions = {}): DriverContext {
  const holder = win as unknown as Record<symbol, DriverContext | undefined>;
  const existing = holder[DRIVER_KEY];
  if (existing !== undefined) return existing;
  const isTop = isTopFrame(win);
  const frameNumber = options.frameNumber ?? (isTop ? 0 : 1 + Math.floor(Math.random() * FRAME_NUMBER_RANGE));
  const refs = createRefTable(frameNumber);
  const context: DriverContext = { documentId: randomHex(DOCUMENT_ID_BYTES), frameId: `f${frameNumber}`, isTop, ...(options.nonce === undefined ? {} : { nonce: options.nonce }), refs };
  Object.defineProperty(win, DRIVER_KEY, { value: context, enumerable: false, configurable: false, writable: false });
  win.addEventListener("pagehide", () => refs.invalidateAll());
  return context;
}
