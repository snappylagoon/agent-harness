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
