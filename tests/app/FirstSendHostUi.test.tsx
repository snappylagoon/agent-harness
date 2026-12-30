import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createDispatcher, localCaller, localTransport } from "@agent-harness/api";
import { createLocalClient, type AgentClient } from "@agent-harness/client-sdk";
import { AiRole } from "@agent-harness/core";
import { HarnessProbe } from "@agent-harness/harnesses";
import { createHost, type IHost } from "@agent-harness/host";
import { SessionTurnState } from "@agent-harness/sessions/records/Turn";
import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { resetPending } from "@agent-harness/app/features/chat/PendingSession";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { setNewSessionModelPrefs } from "@agent-harness/app/features/chat/NewSessionModelPrefs";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { ANN } from "../api/Support";
import { quietChat } from "../host/QuietChat";
import { counting } from "./CountingClient";
import { cleanup, fireEvent, releaseDom, render, setOnScreen, waitFor, within } from "./Dom";

releaseDom();
const MESSAGE = "Wave 13 first send from the composer";
const REPLY = "Wave 13 persisted reply from the controlled fake provider";
const WAIT = { timeout: 15_000 };

test("Enter on a fresh chat persists exactly one completed host turn and renders its reply", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wave13-first-send-host-"));
  const root = dir.replaceAll("\\", "/");
  const previousHash = window.location.hash;
  const savedStorage = Object.entries(window.localStorage);
  let host: IHost | undefined;
  let client: AgentClient | undefined;
  try {
    window.localStorage.clear();
    resetPluginState();
    resetLayouts();
    resetPending();
    resetSessionFeeds();
    resetFlags();
    setOnScreen(() => true);
    setFlag("composerCodemirror", false);
    setNewSessionModelPrefs({ useDefaultModel: true, defaultModel: "fake:scripted" });

    // Same host plugins as api/Support and LiveUi; no API listener or HTTP transport.
    const realHost = await createHost({
      plugins: [
        { id: "clock", module: "@agent-harness/plugin-clock/System" },
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${root}/host.db` } },
        { id: "models", module: "@agent-harness/plugin-models/Inline" },
        { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [REPLY], cycle: true } },
        { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
        { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ],
      agent: { model: "fake:scripted" },
      embedding: "none",
      files: { kind: "local", directory: `${root}/files` },
      trace: { directory: `${root}/trace`, flushSeconds: 0 },
      workspaces: `${root}/workspaces`,
      following: true,
      polling: { heartbeatSeconds: 0 },
      loops: { recovery: false, embedding: false, files: false },
      harnesses: { probe: new HarnessProbe({ resolve: () => null }) },
    });
    host = realHost;
    await quietChat(realHost);
    const transport = localTransport(createDispatcher(realHost), localCaller(ANN, "default"));
    const raw = createLocalClient(transport.dispatch, { subscribe: transport.subscribe });
    client = raw;
    const counts = new Map<string, number>();
    const connection: Connection = {
      mode: "browser", client: counting(raw, counts), label: "Wave 13 disposable host",
      dispose: () => raw.close(),
    };
    window.location.hash = "#/chats/new";
    const view = render(<App connection={connection} />);
    const box = await waitFor(() => view.getByRole("textbox", { name: "Message" }), WAIT);
    fireEvent.change(box, { target: { value: MESSAGE } });
    fireEvent.keyDown(box, { key: "Enter", code: "Enter" });

    const sessionId = await waitFor(() => {
      const id = /sessions\/([A-Za-z0-9_-]+)/.exec(window.location.hash)?.[1];
      if (id === undefined) throw new Error("First send has not opened its chat yet");
      return id;
    }, WAIT);
    const persisted = await waitFor(async () => {
      const { items } = await realHost.listTurns({ caller: ANN, sessionId });
      expect(items).toHaveLength(1);
      const turn = items[0];
      if (turn === undefined) throw new Error("First send has not persisted a turn yet");
      expect(turn.state).toBe(SessionTurnState.FinalAnswer);
      return turn;
    }, WAIT);
    const transcript = await raw.sessions.transcript({ sessionId });
    expect(transcript.items).toHaveLength(1);
    expect(transcript.items[0]?.turn.id).toBe(persisted.id);
    for (const [role, text] of [[AiRole.USER, MESSAGE], [AiRole.ASSISTANT, REPLY]] as const) {
      expect(transcript.items[0]?.messages).toContainEqual(expect.objectContaining({
        message: expect.objectContaining({ role, content: expect.arrayContaining([
          expect.objectContaining({ kind: "text", text }),
        ]) }),
      }));
    }
    await waitFor(() => {
      const cards = view.container.querySelectorAll<HTMLElement>("article[data-turn]");
      expect(cards).toHaveLength(1);
      const card = cards[0];
      if (card === undefined) throw new Error("The persisted turn has not rendered yet");
      expect(card.getAttribute("data-turn")).toBe(persisted.id);
      expect(card.textContent).toContain(MESSAGE);
      expect(within(card).getByText(REPLY)).toBeTruthy();
    }, WAIT);
    expect(counts.get("sessions.create")).toBe(1);
    expect(counts.get("turns.start")).toBe(1);
    expect((await realHost.listTurns({ caller: ANN, sessionId })).items).toHaveLength(1);
  } finally {
    try {
      cleanup();
      resetPending();
      resetSessionFeeds();
      resetLayouts();
      resetPluginState();
      window.localStorage.clear();
      for (const [key, value] of savedStorage) window.localStorage.setItem(key, value);
      resetFlags();
      setOnScreen(() => true);
      window.location.hash = previousHash;
    } finally {
      try { await client?.close(); }
      finally {
        try { await host?.dispose(); }
        finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
      }
    }
  }
}, 60_000);
