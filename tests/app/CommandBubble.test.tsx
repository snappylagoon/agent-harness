import { afterEach, expect, test } from "bun:test";
import { cleanup, render, releaseDom } from "./Dom";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { TurnMessages } from "@agent-harness/app/features/chat/TurnMessages";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";
import { PanelKind } from "@agent-harness/app/features/chat/QueueMachines";


releaseDom();
afterEach(cleanup);

const LINE = "/review src/a.ts";
const EXPANSION = "Review the changes in the working folder. src/a.ts";
const parts = [
  { kind: "text", text: LINE, source: { kind: "command_line", name: "review" } },
  { kind: "text", text: EXPANSION, source: { kind: "command", name: "review" } },
];

test.each([
  ["a prompt command", parts, LINE, EXPANSION],
  ["a message stored before the command parts (the expansion alone)", [{ kind: "text", text: EXPANSION }], EXPANSION, LINE],
] as const)("the bubble of %s", async (_name, content, shown, hidden) => {
  const demo = createDemoBackend();
  const live = reduceFeed(emptyLiveTurn(), { e: { kind: FeedKind.messageAppended, seq: 1, message: { role: "user", content } } });
  const ui = render(
    <ClientProvider value={{ client: demo.client, mode: "demo", label: "Fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <TurnMessages view={viewOfLive(live, "turn")} />
      </QueryClientProvider>
    </ClientProvider>,
  );
  const bubbles = Array.from(ui.container.querySelectorAll("[data-slot=bubble]"));
  expect(bubbles.map((bubble) => bubble.textContent)).toEqual([shown]);
  expect(ui.container.textContent).not.toContain(hidden === shown ? "\u0000" : hidden);
  expect(ui.container.querySelector("[role=group][aria-label=Skills]")).toBeNull();
  ui.unmount();
  await demo.client.close();
});

test("the queue panel shows the line typed for a queued prompt command, not its expansion", async () => {
  const { default: QueuePanel } = await import("@agent-harness/app/features/chat/QueuePanel");
  const demo = createDemoBackend();
  const queue = {
    steering: [],
    queued: [{ entry: { id: "r1", content: { role: "user", content: parts } }, ui: { kind: "queued" }, failure: null }],
    depth: 1,
    mode: { kind: PanelKind.Idle },
    sort: { kind: "idle" },
    sortable: false,
  };
  const ui = render(
    <ClientProvider value={{ client: demo.client, mode: "demo", label: "Fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <QueuePanel queue={queue as never} onEdit={() => undefined} />
      </QueryClientProvider>
    </ClientProvider>,
  );
  expect(Array.from(ui.container.querySelectorAll("[data-slot=queue-item] p")).map((one) => one.textContent)).toEqual([LINE]);
  ui.unmount();
  await demo.client.close();
});
