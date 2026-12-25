import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import {
  OptimisticSendEventKind,
  OptimisticSendKind,
  isOptimisticTurnId,
  optimisticSendIdle,
  optimisticSendView,
  optimisticSlotKey,
  optimisticSlotOf,
  optimisticTurnId,
  reduceOptimisticSend,
} from "@agent-harness/app/features/chat/OptimisticTurn";
import { LiveTurnPhase } from "@agent-harness/app/feed/TurnStatus";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { cleanup, fireEvent, releaseDom, render, setOnScreen, waitFor } from "./Dom";

releaseDom();
afterEach(() => {
  cleanup();
  resetSessionFeeds();
  setOnScreen(() => true);
});

describe("OptimisticTurn state machine", () => {
  test("Submit -> Accepted -> Settled preserves slot key across optimistic and server turn ids", () => {
    const submitted = reduceOptimisticSend(optimisticSendIdle, {
      type: OptimisticSendEventKind.Submit,
      nonce: 7,
      sessionId: "s-1",
      timelineId: "tl-1",
      text: "Hello again",
      startedAt: 10_000,
    });
    expect(submitted.kind).toBe(OptimisticSendKind.Sending);
    expect(optimisticSlotOf(submitted, optimisticTurnId(7))).toBe(optimisticSlotKey(7));
    expect(optimisticSlotOf(submitted, "turn-real")).toBeNull();
    expect(isOptimisticTurnId(optimisticTurnId(7))).toBe(true);
    expect(isOptimisticTurnId("turn-real")).toBe(false);

    if (submitted.kind !== OptimisticSendKind.Sending) throw new Error("expected Sending");
    const view = optimisticSendView(submitted);
    expect(view.live).toBe(true);
    expect(view.phase).toBe(LiveTurnPhase.PreparingRequest);
    expect(view.userText).toBe("Hello again");
    expect(view.startedAt).toBe(10_000);

    const accepted = reduceOptimisticSend(submitted, {
      type: OptimisticSendEventKind.Accepted,
      nonce: 7,
      turnId: "turn-real",
      timelineId: "tl-1",
    });
    expect(accepted.kind).toBe(OptimisticSendKind.Confirmed);
    expect(optimisticSlotOf(accepted, optimisticTurnId(7))).toBe(optimisticSlotKey(7));
    expect(optimisticSlotOf(accepted, "turn-real")).toBe(optimisticSlotKey(7));

    const settled = reduceOptimisticSend(accepted, { type: OptimisticSendEventKind.Settled, nonce: 7 });
    expect(settled).toBe(optimisticSendIdle);
  });

  test("stale nonce events do not clear a newer optimistic send", () => {
    const first = reduceOptimisticSend(optimisticSendIdle, {
      type: OptimisticSendEventKind.Submit,
      nonce: 1,
      sessionId: "s-1",
      timelineId: null,
      text: "first",
      startedAt: 1_000,
    });
    const second = reduceOptimisticSend(first, {
      type: OptimisticSendEventKind.Submit,
      nonce: 2,
      sessionId: "s-1",
      timelineId: null,
      text: "second",
      startedAt: 2_000,
    });
    expect(reduceOptimisticSend(second, { type: OptimisticSendEventKind.Failed, nonce: 1 })).toBe(second);
    expect(reduceOptimisticSend(second, { type: OptimisticSendEventKind.Accepted, nonce: 1, turnId: "t1", timelineId: null })).toBe(second);
    expect(reduceOptimisticSend(second, { type: OptimisticSendEventKind.Failed, nonce: 2 })).toBe(optimisticSendIdle);
  });
});

describe("Nth-turn optimistic send in ChatScreen", () => {
  test("shows Preparing request immediately while turns.start is in flight, then hands off seamlessly to the server turn without duplicating the user bubble", async () => {
    const { client } = createDemoBackend({ validate: true });
    const { session } = await client.sessions.create({ title: "Existing chat" });
    const first = await client.turns.start({ sessionId: session.id, message: "Earlier message" });
    for await (const _line of client.turns.follow({ sessionId: session.id, turnId: first.turn!.id })) {
      // Wait for first turn to settle.
    }

    let releaseStart: () => void = () => undefined;
    const holdStart = new Promise<void>((resolve) => { releaseStart = resolve; });
    let releaseFollow: () => void = () => undefined;
    const holdFollow = new Promise<void>((resolve) => { releaseFollow = resolve; });

    const originalStart = client.turns.start.bind(client.turns);
    client.turns.start = async (...args) => {
      await holdStart;
      return await originalStart(...args);
    };
    const originalFollow = client.turns.follow.bind(client.turns);
    client.turns.follow = (...args) => {
      const stream = originalFollow(...args);
      return new Proxy(stream, {
        get(target, key, receiver) {
          return key === Symbol.asyncIterator
            ? async function* () {
                await holdFollow;
                yield* target;
              }
            : Reflect.get(target, key, receiver);
        },
      });
    };

    window.location.hash = `#/sessions/${session.id}`;
    const ui = render(<App connection={{ mode: "demo", client, label: "Demo", dispose: () => client.close() }} />);
    try {
      await waitFor(() => expect(ui.container.querySelector(`article[data-turn="${first.turn!.id}"]`)).not.toBeNull(), { timeout: 8000 });

      const input = ui.getByRole("textbox", { name: "Message" });
      fireEvent.change(input, { target: { value: "Second optimistic message" } });
      fireEvent.keyDown(input, { key: "Enter", code: "Enter" });

      // Immediately shows an optimistic card with Preparing request while turns.start is held.
      const optimisticCard = await waitFor(() => {
        const cards = ui.container.querySelectorAll("article[data-turn]");
        expect(cards).toHaveLength(2);
        return cards[1]!;
      }, { timeout: 8000 });

      expect(optimisticCard.getAttribute("data-turn")).toMatch(/^optimistic:/);
      expect(optimisticCard.textContent).toContain("Second optimistic message");
      expect(optimisticCard.querySelector("[data-slot=work-header]")?.textContent).toBe("Preparing request");

      // Release turns.start: the card transitions to Starting agent while the follow stream is still held,
      // reusing the exact same DOM article element and never duplicating the user message.
      releaseStart();
      await waitFor(() => {
        const cards = ui.container.querySelectorAll("article[data-turn]");
        expect(cards).toHaveLength(2);
        expect(cards[1]!.getAttribute("data-turn")).not.toMatch(/^optimistic:/);
        expect(cards[1]!.querySelector("[data-slot=work-header]")?.textContent).toBe("Starting agent");
      }, { timeout: 8000 });

      expect(ui.container.querySelectorAll("article[data-turn]")[1]).toBe(optimisticCard);
      expect(ui.getAllByText("Second optimistic message")).toHaveLength(1);

      // Release follow stream: turn streams and settles cleanly with one user bubble.
      releaseFollow();
      await waitFor(() => {
        const card = ui.container.querySelectorAll("article[data-turn]")[1]!;
        const header = card.querySelector("[data-slot=work-header]");
        expect(header === null || /^Worked/.test(header.textContent ?? "")).toBe(true);
      }, { timeout: 8000 });
      expect(ui.getAllByText("Second optimistic message")).toHaveLength(1);
    } finally {
      releaseStart();
      releaseFollow();
      ui.unmount();
    }
  }, 60000);

  test("drops the optimistic card and restores the draft when turns.start fails", async () => {
    const { client } = createDemoBackend({ validate: true });
    const { session } = await client.sessions.create({ title: "Failure chat" });
    const first = await client.turns.start({ sessionId: session.id, message: "Earlier message" });
    for await (const _line of client.turns.follow({ sessionId: session.id, turnId: first.turn!.id })) {
      // Wait for first turn to settle.
    }

    let rejectStart: (error: Error) => void = () => undefined;
    client.turns.start = () => new Promise((_, reject) => { rejectStart = reject; });

    window.location.hash = `#/sessions/${session.id}`;
    const ui = render(<App connection={{ mode: "demo", client, label: "Demo", dispose: () => client.close() }} />);
    try {
      await waitFor(() => expect(ui.container.querySelector(`article[data-turn="${first.turn!.id}"]`)).not.toBeNull(), { timeout: 8000 });

      const input = ui.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: "Message that fails" } });
      fireEvent.keyDown(input, { key: "Enter", code: "Enter" });

      await waitFor(() => expect(ui.container.querySelectorAll("article[data-turn]")).toHaveLength(2), { timeout: 8000 });
      expect(ui.container.querySelectorAll("article[data-turn]")[1]!.querySelector("[data-slot=work-header]")?.textContent).toBe("Preparing request");

      rejectStart(new Error("network down"));

      await waitFor(() => expect(ui.container.querySelectorAll("article[data-turn]")).toHaveLength(1), { timeout: 8000 });
      await waitFor(() => expect(input.value).toBe("Message that fails"), { timeout: 8000 });
    } finally {
      ui.unmount();
    }
  }, 60000);
});
