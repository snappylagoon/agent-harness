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
