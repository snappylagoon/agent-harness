import { expect } from "bun:test";

import { ACP_PROTOCOL_VERSION, AcpAgentMethod, AcpAgentNotification, AcpClientMethod, AcpClientNotification, AcpConnection, createAcpPipePair } from "@agent-harness/acp";
import { PROMPT_OPEN_MESSAGE } from "@agent-harness/acp-agent";
import type { Script, StreamScript } from "@agent-harness/client-sdk/testing";

import { SERVER, cli, feed } from "../cli/Support";
import type { Ran } from "../cli/Support";
import { acpRun } from "../cli/AcpSupport";
import { steps } from "./Steps";
import type { World } from "./World";

// `agha acp` as an editor sees it: the real command (main, the host) over the SDK's fake client, an AcpConnection as the editor on its
// standard input and output. The fake server's turn is a table of feed rows. State lives beside the World, keyed by it.

type Gate = { readonly promise: Promise<void>; open(): void };
type Stage = {
  readonly editor: AcpConnection;
  readonly exit: Promise<Ran>;
  readonly updates: unknown[];
  permission: string;
  prompt?: Promise<{ stopReason: string }>;
  second?: Promise<unknown>;
  sessionId?: string;
};
const stages = new WeakMap<World, Stage>();
const stageOf = (world: World): Stage => {
  const stage = stages.get(world);
  expect(stage).toBeDefined();
  return stage!;
};

const gate = (): Gate => {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let waited = 0; !condition(); waited += 5) {
    if (waited > 3000) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

steps.step("an editor connected to agha acp over a fake server whose turn:", (world: World, rows: string[][]) => {
  const answered = gate();
  const canceled = gate();
  const events: (Record<string, unknown> | Promise<void>)[] = [];
  let hold = false;
  for (const [kind, value] of rows) {
    if (kind === "text") {
      events.push({ kind: "model.delta", messageId: "m1", delta: { kind: "text", text: value } });
    } else if (kind === "asks to run") {
      events.push({ kind: "tool.approval_requested", askId: "approve:tu1", call: { name: value, toolUseId: "tu1", input: {} } });
    } else if (kind === "waits for") {
      events.push(value === "the answer" ? answered.promise : canceled.promise);
    } else if (kind === "stays open") {
      hold = true;
    } else {
      events.push({ kind: "turn.ended", state: value });
    }
  }
  const script: Script = {
    "projects.add": { id: "prj_1" },
    "sessions.create": { session: { id: "ses_1" }, timeline: {}, created: true },
    "turns.start": { request: {}, turn: { id: "trn_1", state: "pending" }, queued: false, waitingOn: null, created: true },
    "turns.answer": () => (answered.open(), { held: true, requestId: null }),
    "turns.cancel": () => (canceled.open(), {}),
  };
  const follow: NonNullable<StreamScript["turns.follow"]> = (_params, request) =>
    (async function* () {
      let seq = 0;
      for (const event of events) {
        if (event instanceof Promise) {
          await event;
        } else {
          seq += 1;
          yield feed(seq, event);
        }
      }
      if (hold) {
        await new Promise<void>((resolve) => request.signal?.addEventListener("abort", () => resolve(), { once: true }));
      }
    })();
  const [editorEnd, programEnd] = createAcpPipePair();
  const editor = new AcpConnection(editorEnd);
  const updates: unknown[] = [];
  const stage: Stage = { editor, updates, permission: "allow_once", exit: undefined as never };
  editor.onNotification(AcpClientNotification.SessionUpdate, (params) => void updates.push(params));
  editor.onRequest(AcpClientMethod.SessionRequestPermission, () => ({ outcome: { outcome: "selected", optionId: stage.permission } }));
  const run = cli(["acp", ...SERVER], { script, streams: { "turns.follow": follow }, ...acpRun(programEnd).options });
  void run.then(() => editorEnd.close());
  Object.assign(stage, { exit: run });
  stages.set(world, stage);
  world.cleanups.push(() => editor.close());
});

steps.step("the editor answers a permission request with {string}", (world: World, optionId: string) => {
  stageOf(world).permission = optionId;
});

steps.step("the editor starts a session and sends the prompt {string}", async (world: World, text: string) => {
  const stage = stageOf(world);
  await stage.editor.request(AcpAgentMethod.Initialize, { protocolVersion: ACP_PROTOCOL_VERSION });
  const created = (await stage.editor.request(AcpAgentMethod.SessionNew, { cwd: process.cwd(), mcpServers: [] })) as { sessionId: string };
  stage.sessionId = created.sessionId;
  stage.prompt = stage.editor.request<{ stopReason: string }>(AcpAgentMethod.SessionPrompt, { sessionId: created.sessionId, prompt: [{ type: "text", text }] });
  stage.prompt.catch(() => undefined);
});

steps.step("the prompt ends with the stop reason {string}", async (world: World, reason: string) => {
  expect((await stageOf(world).prompt)?.stopReason).toBe(reason);
});

steps.step("the editor has seen the text {string}", async (world: World, text: string) => {
  const stage = stageOf(world);
  await until(() => JSON.stringify(stage.updates).includes(text), `the text ${text}`);
});

steps.step("the editor cancels the session", async (world: World) => {
  const stage = stageOf(world);
  await until(() => stage.updates.length > 0, "the first update");
  stage.editor.notify(AcpAgentNotification.SessionCancel, { sessionId: stage.sessionId });
});

steps.step("the editor sends a second prompt for the session", (world: World) => {
  const stage = stageOf(world);
  stage.second = stage.editor.request(AcpAgentMethod.SessionPrompt, { sessionId: stage.sessionId, prompt: [{ type: "text", text: "again" }] });
  stage.second.catch(() => undefined);
});

steps.step("the second prompt is refused as already open", async (world: World) => {
  await expect(stageOf(world).second).rejects.toThrow(PROMPT_OPEN_MESSAGE);
});

steps.step("the server was told to answer the ask as approved {string}", async (world: World, approved: string) => {
  const stage = stageOf(world);
  stage.editor.close();
  const ran = await stage.exit;
  const answer = ran.fake.calls.find((call) => call.method === "turns.answer");
  expect((answer?.params as { approved: boolean }).approved).toBe(approved === "true");
});

steps.step("the editor closes standard input", (world: World) => {
  stageOf(world).editor.close();
});

steps.step("the process exits with code {int}", async (world: World, code: number) => {
  const ran = await stageOf(world).exit;
  expect(ran.code).toBe(code);
});
