import { afterEach, expect, test } from "bun:test";
import { createClient } from "@agent-harness/client-sdk";
import { AiMessageSchema, AiRole, newId } from "@agent-harness/core";
import { sessionMessageOf } from "@agent-harness/sessions/records";

import { ANN, cleanup, startServer } from "./Support";

afterEach(cleanup);

test("the API lists a delegate's model and opens its transcript with a tool image", async () => {
  const { host, url } = await startServer();
  const { session: parent } = await host.createSession({ caller: ANN });
  const { session: child } = await host.createSession({ caller: ANN, parentSessionId: parent.id });
  const { turn } = await host.generate({ caller: ANN, sessionId: child.id, message: "Inspect the screenshot." });
  await host.updateSession({ caller: ANN, sessionId: child.id, labels: { model: "fake:future-choice" } });
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYh0AAAAASUVORK5CYII=";
  const result = AiMessageSchema.parse({
    id: newId(), role: AiRole.TOOL,
    content: [
      { kind: "tool_result", toolUseId: "read-image", output: "Screenshot", isError: false },
      { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: png } },
    ],
  });
  await host.withEnv(async ({ uow }) => {
    const sequence = await uow.messages.count(turn.id);
    await uow.messages.append(sessionMessageOf(turn.id, sequence, result));
    await uow.commit();
  });

  const client = createClient({ baseUrl: url, token: "agha_ann_secret" });
  try {
    const delegates = await client.sessions.delegates({ sessionId: parent.id });
    expect(delegates.items.find((row) => row.id === child.id)?.model).toBe("fake:scripted");
    const [transcript, detail] = await Promise.all([
      client.sessions.transcript({ sessionId: child.id }),
      client.turns.get({ sessionId: child.id, turnId: turn.id }),
    ]);
    for (const messages of [transcript.items[0]?.messages, detail.messages]) {
      expect(messages?.find((row) => row.id === result.id)?.message.content).toContainEqual(
        expect.objectContaining({ kind: "file", mediaType: "image/png", source: { kind: "bytes", data: png } }),
      );
    }
  } finally {
    await client.close();
  }
}, 20_000);

test("compaction summary messages are omitted from API transcripts while keeping normal user messages", async () => {
  const { AiSummarizedSchema, stepMessage } = await import("@agent-harness/agent/records/Messages");
  const { aiMessageFromText } = await import("@agent-harness/core");
  const { host, url } = await startServer();
  const { session } = await host.createSession({ caller: ANN });
  const { turn } = await host.generate({ caller: ANN, sessionId: session.id, message: "Hello before compaction" });
  const summaryId = newId();
  const summaryMessage = aiMessageFromText(AiRole.USER, "Summary of the earlier conversation:\n\nCondensed history", { id: summaryId });
  const summarizedStep = stepMessage([
    AiSummarizedSchema.parse({
      node: "summaries.session",
      summaryMessageId: summaryId,
      body: "Condensed history",
      covers: ["msg-1"],
      address: "fake:scripted",
      usage: { inputTokens: 10, outputTokens: 5 },
    }),
  ], { id: newId() });
  await host.withEnv(async ({ uow }) => {
    const sequence = await uow.messages.count(turn.id);
    await uow.messages.append(sessionMessageOf(turn.id, sequence, summaryMessage));
    await uow.messages.append(sessionMessageOf(turn.id, sequence + 1, summarizedStep));
    await uow.commit();
  });

  const client = createClient({ baseUrl: url, token: "agha_ann_secret" });
  try {
    const [transcript, detail] = await Promise.all([
      client.sessions.transcript({ sessionId: session.id }),
      client.turns.get({ sessionId: session.id, turnId: turn.id }),
    ]);
    for (const messages of [transcript.items[0]?.messages, detail.messages]) {
      expect(messages?.some((row) => row.id === summaryId)).toBe(false);
      expect(messages?.some((row) => row.message.role === "user")).toBe(true);
    }
  } finally {
    await client.close();
  }
}, 20_000);
