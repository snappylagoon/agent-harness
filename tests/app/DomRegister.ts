import { GlobalRegistrator } from "@happy-dom/global-registrator";

const NATIVE = ["Blob", "File", "FormData", "fetch", "Request", "Response", "Headers", "WebSocket", "AbortController", "AbortSignal"] as const;
const native = Object.fromEntries(NATIVE.map((name) => [name, (globalThis as Record<string, unknown>)[name]]));
GlobalRegistrator.register({ url: "http://localhost/" });

let rule: (element: Element) => boolean = () => true;
export const setOnScreen = (next: (element: Element) => boolean): void => {
  rule = next;
};
class ReportingObserver {
  constructor(private readonly report: IntersectionObserverCallback) {}
  observe(element: Element): void {
    if (rule(element)) {
      queueMicrotask(() => this.report([{ isIntersecting: true, target: element } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
    }
  }
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}
Object.assign(globalThis, { IntersectionObserver: ReportingObserver });
Object.assign(window, { IntersectionObserver: ReportingObserver });

for (const name of NATIVE) {
  Object.defineProperty(globalThis, name, { value: native[name], writable: true, configurable: true });
}

// happy-dom has no canvas 2D context (getContext returns null). A no-op one lets canvas-drawn UI (Dot Matrix) mount in tests; nothing is painted.
function context2d(): CanvasRenderingContext2D {
  const values: Record<PropertyKey, unknown> = { filter: "none", globalAlpha: 1, lineWidth: 1 };
  const calls: Record<string, (...args: never[]) => unknown> = {
    getImageData: ((_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h })) as (...args: never[]) => unknown,
    measureText: (() => ({ width: 0 })) as (...args: never[]) => unknown,
  };
  return new Proxy({} as CanvasRenderingContext2D, {
    get: (_target, key) => (key in values ? values[key] : (calls[key as string] ?? ((): void => {}))),
    set: (_target, key, value) => {
      values[key] = value;
      return true;
    },
  });
}

const nativeGetContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function getContext(this: HTMLCanvasElement, kind: string, ...rest: unknown[]): unknown {
  const real = (nativeGetContext as (...args: unknown[]) => unknown).call(this, kind, ...rest);
  return real ?? (kind === "2d" ? context2d() : real);
} as typeof HTMLCanvasElement.prototype.getContext;
