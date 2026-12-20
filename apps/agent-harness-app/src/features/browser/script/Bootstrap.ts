import { createRefTable, type RefTable } from "./Refs";
import { randomHex } from "./Primordials";

export const DRIVER_KEY = Symbol.for("agent-harness.browser-driver");

export interface DriverContext {
  readonly documentId: string;
  readonly frameId: string;
  readonly isTop: boolean;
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
