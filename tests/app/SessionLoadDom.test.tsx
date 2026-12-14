import { afterEach, expect, test } from "bun:test";
import { Profiler } from "react";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { cleanup, render, releaseDom, setOnScreen, waitFor } from "./Dom";

// The chat when a session opens, in the DOM on the demo world with a long transcript: the requests it makes (in order) and the commits and render time React reports.
// `SESSION_TURNS` (default 40) is the length of the transcript. Numbers from happy-dom are counts and relative timings, not a real window's paint.

releaseDom();
afterEach(() => {
  cleanup();
  setOnScreen(() => true);
});

const TURNS = Number(process.env["SESSION_TURNS"] ?? 40);
const ANSWER = "## Result\n\nSome **bold** text and a list:\n\n- one\n- two\n\n```ts\nconst value = 1;\n```\n\n".repeat(8);

type Call = { readonly path: string; readonly at: number };

function logged(client: object, calls: Call[], start: () => number, override: Record<string, (params: unknown) => unknown>): object {
  const wrap = (target: object, path: string): object =>
    new Proxy(target, {
      get(inner, key, receiver) {
        const value = Reflect.get(inner, key, receiver);
        const name = path === "" ? String(key) : `${path}.${String(key)}`;
        if (typeof value === "function") {
          return (...args: unknown[]) => {
            calls.push({ path: name, at: performance.now() - start() });
            const replaced = override[name];
            return replaced === undefined ? value.apply(inner, args) : Promise.resolve(replaced(args[0]));
          };
        }
        return typeof value === "object" && value !== null ? wrap(value, name) : value;
      },
    });
  return wrap(client, "");
}

test(`opening a session of ${TURNS} turns`, async () => {
  const demo = createDemoBackend({ validate: false });
  const { session } = await demo.client.sessions.create({ title: "Long" });
  await demo.client.turns.start({ sessionId: session.id, message: "use the tool" });
  await waitFor(async () => expect((await demo.client.sessions.transcript({ sessionId: session.id })).items[0]?.turn.state).toBe("final_answer"), { timeout: 8000 });
  const page = await demo.client.sessions.transcript({ sessionId: session.id });
  const template = page.items[0]!;
  const pageTemplate = page;
  const items = Array.from({ length: TURNS }, (_, index) => {
    const id = `long-${index}`;
    return {
      ...template,
      turn: { ...template.turn, id, depth: index + 1 },
      messages: template.messages.map((message) => ({
        ...message,
        id: `${id}-${message.id}`,
        turnId: id,
        message: message.message.role === "assistant" && message.sequence === 3 ? { role: "assistant", content: [{ kind: "text", text: ANSWER }] } : message.message,
      })),
      toolCalls: template.toolCalls.map((call) => ({ ...call, turnId: id, callId: `${id}-${call.callId}` })),
    };
  });
  let origin = performance.now();
  const calls: Call[] = [];
  const client = logged(demo.client, calls, () => origin, {
    // a host that pages like the real one: `limit` turns after the depth of `cursor`
    "sessions.transcript": (params) => {
      const { limit = 20, cursor } = params as { limit?: number; cursor?: string };
      const rest = items.filter((item) => item.turn.depth > Number(cursor ?? 0));
      const page = rest.slice(0, limit);
      return { ...pageTemplate, items: page, nextCursor: rest.length > page.length ? String(page[page.length - 1]!.turn.depth) : null };
    },
  });
  const connection = { mode: "demo", client, label: "bench", dispose: () => demo.client.close() } as unknown as Connection;

  const durations: number[] = [];
  // a window shows the last few cards: the DOM has no layout, so say which are on screen
  setOnScreen((element) => {
    const turns = [...document.querySelectorAll("article[data-turn]")];
    const at = turns.findIndex((turn) => turn.contains(element));
    return at >= turns.length - 5;
  });
  let commits = 0;
  let actual = 0;
  window.location.hash = `#/sessions/${session.id}`;
  origin = performance.now();
  const view = render(
    <Profiler id="app" onRender={(_id, _phase, duration) => { commits += 1; actual += duration; durations.push(duration); }}>
      <App connection={connection} />
    </Profiler>,
  );
  const shown = (): number => view.container.querySelectorAll("article[data-turn]").length;
  await waitFor(() => expect(shown()).toBeGreaterThan(0), { timeout: 20000 });
  const firstTurnMs = performance.now() - origin;
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const settledCommits = commits;
  const byPath = new Map<string, number>();
  for (const call of calls) byPath.set(call.path, (byPath.get(call.path) ?? 0) + 1);
  console.log(`SESSION_LOAD turns=${TURNS} shown=${shown()} firstTurnMs=${firstTurnMs.toFixed(0)} commits=${settledCommits} renderMs=${actual.toFixed(0)} requests=${calls.length}`);
  console.log(`  slowest commits (ms): ${[...durations].sort((a, b) => b - a).slice(0, 4).map((d) => d.toFixed(0)).join(", ")}`);
  console.log(calls.map((call) => `  +${call.at.toFixed(0).padStart(5)}ms ${call.path}`).join("\n"));
  console.log(`  distinct: ${[...byPath].map(([path, count]) => `${path}x${count}`).join(", ")}`);
  expect(shown()).toBeGreaterThan(0);
}, 60000);
