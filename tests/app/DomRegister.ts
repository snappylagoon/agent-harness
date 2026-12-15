import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Imported first by `Dom.ts`: a side effect that must run before the testing library (and React DOM) load, because they read `document` at import.
const NATIVE = ["Blob", "File", "FormData", "fetch", "Request", "Response", "Headers", "WebSocket", "AbortController", "AbortSignal"] as const;
const native = Object.fromEntries(NATIVE.map((name) => [name, (globalThis as Record<string, unknown>)[name]]));
GlobalRegistrator.register({ url: "http://localhost/" });

// happy-dom has an `IntersectionObserver` that never reports. A DOM has no layout, so this one reports from a rule a test can set: by default every element is on screen
// (the chat's cards read what they show), and `onScreen(rule)` in `Dom.ts` narrows it.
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

// happy-dom replaces these with its own classes, and a Blob of its own is "[object Blob]" to Bun's fetch (a native Blob is just as lost on happy-dom's fetch),
<<<<<<< HEAD
// so the body classes, the fetch family, AbortController and AbortSignal (native fetch rejects a happy-dom signal: "signal is not of type AbortSignal") and WebSocket (the real-host transport of BusRefreshHost) go together (the media bindings, the SDK upload). One bun process runs every test file, so the replacement leaked into the files that run after the app ones: Bun's stay in force.
=======
// (Bun's fetch also rejects a happy-dom AbortSignal: "signal is not of type AbortSignal", which made every MCP connect and webhook call of the later files fail after its timeout),
// so the body classes, the fetch family, AbortController/AbortSignal and WebSocket (the real-host transport of BusRefreshHost) go together (the media bindings, the SDK upload). One bun process runs every test file, so the replacement leaked into the files that run after the app ones: Bun's stay in force.
>>>>>>> fix/r1-full-test-run-incomplete
// happy-dom keeps using its own inside its elements and its FileReader.
for (const name of NATIVE) {
  Object.defineProperty(globalThis, name, { value: native[name], writable: true, configurable: true });
}
