import { afterEach, expect, test } from "bun:test";
import { cleanup, render, releaseDom } from "./Dom";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { UserMessageBubble } from "@agent-harness/app/features/chat/UserMessageBubble";

releaseDom();
afterEach(cleanup);

const draw = (text: string) => render(<ClientProvider value={{ client: createDemoBackend().client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><UserMessageBubble messageKey={text} text={text} references={[{ kind: "file", id: "src/a.ts" }]} /></QueryClientProvider></ClientProvider>).container;

test.each([
  ["a heading and bold", "## Goal\n**Do** it", "h2, strong", 2],
  ["typed line breaks", "one\ntwo\nthree", "br", 2],
  ["a list", "- a\n- b", "li", 2],
  ["typed HTML, shown and not built", "<div>x</div>\n\n<img src=y>", "div[data-slot=clamped-body] img", 0],
] as const)("the person's message draws %s", (_name, text, selector, count) => {
  expect(draw(text).querySelectorAll(selector)).toHaveLength(count);
});

test("typed HTML stays readable", () => {
  expect(draw("<note>keep</note>").textContent).toContain("<note>keep</note>");
});

test("a reference is a pill in the sentence and stays as typed inside code", () => {
  const ui = draw("see [a.ts](file:src/a.ts) and `[a.ts](file:src/a.ts)`");
  expect(ui.querySelector("p")!.textContent).toBe("see a.ts and [a.ts](file:src/a.ts)");
  expect(ui.querySelector("code")!.textContent).toBe("[a.ts](file:src/a.ts)");
});
