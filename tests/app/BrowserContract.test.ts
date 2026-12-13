import { expect, test } from "bun:test";
import { browserTransition } from "@/features/browser/Contract";
import type { BrowserFact, BrowserState } from "@/features/browser/Contract";
import { webAddress } from "@/features/browser/WebAddress";
const initial: BrowserState = { instanceId: "new", seq: 0, phase: "creating" };
const fact: BrowserFact = { scopeKey: "scope", paneId: "pane", instanceId: "new", seq: 1, kind: "snapshot", snapshot: { url: "https://example.com/", title: "Example", canBack: false, canForward: false, phase: "ready", navigationId: 1, error: null } };
test("native facts reject stale instances, duplicate sequence and disposed surfaces", () => {
  const live = browserTransition(initial, fact);
  expect(live.phase).toBe("live");
  for (const [state, event] of [[initial, { ...fact, instanceId: "old" }], [live, fact], [{ ...initial, phase: "closed" }, fact]] as [BrowserState, BrowserFact][]) expect(browserTransition(state,event)).toBe(state);
});
test("desktop addresses normalize domains/local addresses/search and reject privileged schemes", () => {
  for (const [input, output] of [["3000","http://localhost:3000/"],[":3000","http://localhost:3000/"],["m\u00fcnich.de/path","https://xn--mnich-kva.de/path"],["google.pt", "https://google.pt/"], ["localhost:3000", "http://localhost:3000/"], ["two words", "https://search.brave.com/search?q=two+words"], ["https://example.com/a", "https://example.com/a"]]) expect(webAddress(input!)).toBe(output!);
  for (const input of ["0", "70000", "javascript:80", "http://", "file:///secret", "javascript:alert(1)", "data:text/html,x", "tauri://localhost", "https://u:p@example.com"]) expect(() => webAddress(input)).toThrow();
});
