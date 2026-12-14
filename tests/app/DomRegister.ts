import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Imported first by `Dom.ts`: a side effect that must run before the testing library (and React DOM) load, because they read `document` at import.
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
