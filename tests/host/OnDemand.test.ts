import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { chatGraph } from "@agent-harness/sessions/graphs/Chat";
import { AiCallerSchema } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ASPECT_IDS, OPERATIONS, OPERATION_IDS } from "@agent-harness/core/operations/Names";
import { OperationDecidedBy, OperationTrigger } from "@agent-harness/core/operations/Run";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { ScriptedGenerator, answer, chatSystemText, chatTexts } from "../agent/EngineSupport";
import { quietChat } from "./QuietChat";
import { FILES } from "../support/FileTools";


const SUMMARY_OP = OPERATIONS["compaction.context"].id;
const TITLE_OP = OPERATIONS["title.generate"].id;
const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const operator = AiCallerSchema.parse({ id: "quiet-chat" });
const dirs: string[] = [];
const hosts: IHost[] = [];

const SUMMARY = '{"summary":"Earlier we planned a trip to Lisbon and chose the hotel.","left_out":"","keep_messages":[]}';
const TITLE = '{"title":"Lisbon Trip"}';
const LONG = "lorem ipsum dolor sit amet ".repeat(120);
const SECRET = "SECRET-TOKEN-4711";

class RoutedModel extends ScriptedGenerator {
  summary = SUMMARY;
  title = TITLE;
  answerText = LONG;
  private route(context: Parameters<ScriptedGenerator["generate"]>[0]): ReturnType<typeof answer> {
    this.requests.push(context);
    this.calls += 1;
    const system = chatSystemText(context);
    if (/summar/i.test(system)) {
      return answer(this.summary);
    }
    if (/name conversations/i.test(system)) {
      return answer(this.title);
    }
    return answer(this.answerText);
  }
  override generate(context: Parameters<ScriptedGenerator["generate"]>[0]): ReturnType<ScriptedGenerator["generate"]> {
    return Promise.resolve(this.route(context));
  }
  override async *stream(context: Parameters<ScriptedGenerator["stream"]>[0]): ReturnType<ScriptedGenerator["stream"]> {
    yield this.route(context);
  }
  operationRequests(kind: "summarize" | "title") {
    const marker = kind === "summarize" ? /summar/i : /name conversations/i;
    return this.requests.filter((request) => marker.test(chatSystemText(request)));
  }
}

const policy: IAccessPolicy = (() => {
  const owner = new OwnerOnly();
  return {
    canView: (caller, session) => caller.id === "viewer" || owner.canView(caller, session),
    canRun: (caller, session) => owner.canRun(caller, session),
    canAdmin: (caller, session) => owner.canAdmin(caller, session),
    canSearchMemory: () => true,
    canSearchHistory: () => true,
    canReadFull: () => true,
    canConfigureTypes: (caller) => caller.id === "quiet-chat",
    visibility: (caller) => owner.visibility(caller),
  };
})();

type Opened = { readonly host: IHost; readonly dir: string; readonly workspaces: string; readonly model: RoutedModel };

async function open(options: HostOptions = {}, extra: { readonly tools?: boolean; readonly model?: RoutedModel } = {}): Promise<Opened> {
  const dir = mkdtempSync(join(tmpdir(), "host-ondemand-"));
  dirs.push(dir);
  const workspaces = join(dir, "workspaces");
  const model = extra.model ?? new RoutedModel();
  const slash = dir.replaceAll("\\", "/");
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ...(extra.tools === false ? [] : [{ id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { workspaces, tools: [...FILES] } }]),
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: model, commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
    access: policy,
    screen: (text) => text.replaceAll(SECRET, "[redacted]"),
    ...options,
  });
  hosts.push(host);
  await quietChat(host);
  return { host, dir, workspaces, model };
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

const compact = (host: IHost, sessionId: string, caller: typeof ann = ann, guidance?: string) =>
  host.runSessionOperation({ caller, sessionId, operation: SUMMARY_OP, ...(guidance === undefined ? {} : { input: { guidance } }) });
const retitle = (host: IHost, sessionId: string, caller: typeof ann = ann) => host.runSessionOperation({ caller, sessionId, operation: TITLE_OP });

const failure = async (work: Promise<unknown>): Promise<string | undefined> =>
  await work.then(
    () => undefined,
    (error: { code?: string }) => error.code,
  );

async function say(host: IHost, sessionId: string, message: string): Promise<string> {
  const started = await host.startTurn({ caller: ann, sessionId, message });
  const turnId = started.turn!.id;
  const stop = Date.now() + 20_000;
  for (;;) {
    const state = (await host.getTurn({ caller: ann, sessionId, turnId })).turn.state;
    if (state === "final_answer") {
      return turnId;
    }
    if (Date.now() > stop || ["failed", "canceled", "timed_out", "exhausted"].includes(state)) {
      throw new Error(`STALE: the turn is ${state}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const newSession = async (host: IHost, title?: string): Promise<string> => (await host.createSession({ caller: ann, ...(title === undefined ? {} : { title }) })).session.id;
const conversation = async (host: IHost, turns = 2): Promise<string> => {
  const sessionId = await newSession(host);
  for (let n = 1; n <= turns; n += 1) {
    await say(host, sessionId, n === 1 ? "FIRST-QUESTION plan a trip to Lisbon" : `question ${n} about the hotel`);
  }
  return sessionId;
};
const requestText = (request: Parameters<typeof chatTexts>[0]): string => chatTexts(request).join("\n---\n");

describe("running the summary operation by hand", () => {
  test("refuses while a turn runs: session_busy", async () => {
    const gate = new RoutedModel();
    let open_: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (open_ = resolve));
    const slow = Object.assign(gate, {
      generate: async (context: Parameters<ScriptedGenerator["generate"]>[0]) => {
        await held;
        return RoutedModel.prototype.generate.call(gate, context);
      },
    });
    const { host } = await open({}, { model: slow });
    const sessionId = await newSession(host);
    await host.startTurn({ caller: ann, sessionId, message: "hello" });
    expect(await failure(compact(host, sessionId))).toBe("session_busy");
    open_();
  });

  test.each([
    ["no turn yet", 0],
  ])("%s: nothing_to_run, and nothing is stored", async (_name, turns) => {
    const { host, model } = await open();
    const sessionId = turns === 0 ? await newSession(host) : await conversation(host, turns);
    expect(await failure(compact(host, sessionId))).toBe("nothing_to_run");
    expect((await host.listSummaries({ caller: ann, sessionId })).items).toEqual([]);
    expect(model.operationRequests("summarize")).toHaveLength(0);
  });

  test("stores a manual summary revision, resets context measurement, keeps compaction tokens in the ledger and out of session usage, and sends the summary on the next turn", async () => {
    const { host, model } = await open();
    const sessionId = await conversation(host);
    const beforeUsage = await host.sessionUsage({ caller: ann, sessionId });
    const beforeContext = await host.measureContext({ caller: ann, sessionId });
    const out = await compact(host, sessionId);
    const result = out.result as { replacedMessages: number; tokensBefore: number; tokensAfter: number; usage: { inputTokens: number; outputTokens: number } };
    // The newest item, the last answer, stays.
    expect(result.replacedMessages).toBe(3);
    expect(result.tokensBefore).toBeGreaterThan(result.tokensAfter);
    expect(result.tokensAfter).toBeGreaterThan(0);
    expect(out.run).toMatchObject({ operation: SUMMARY_OP, trigger: OperationTrigger.Manual, decidedBy: OperationDecidedBy.Person, attemptCount: 0 });
    const afterUsage = await host.sessionUsage({ caller: ann, sessionId });
    // Its tokens are not the turns' own: they are in the ledger, on the head turn, and do not move the session's count.
    expect(afterUsage.tokens).toBe(beforeUsage.tokens);
    const ledger = await host.withEnv(async (env) => {
      const session = (await env.uow.sessions.get(sessionId))!;
      const turns = await env.uow.turns.onTimeline(session.activeTimelineId!);
      return await env.uow.usage.callsOfTurns(turns.map((turn) => turn.id));
    });
    expect(ledger.filter((row) => row.purpose === SUMMARY_OP).map((row) => row.inputTokens + row.outputTokens)).toEqual([result.usage.inputTokens + result.usage.outputTokens]);
    const afterContext = await host.measureContext({ caller: ann, sessionId });
    expect(afterContext.source).toBe("transcript");
    expect(afterContext.estimatedTokens).toBeLessThan(beforeContext.estimatedTokens);
    expect(afterContext.totalTokens).toBeLessThan(result.tokensBefore);
    const revisions = (await host.listSummaries({ caller: ann, sessionId })).items;
    expect(revisions).toMatchObject([{ id: expect.any(String), revision: 1, trigger: "manual", turnsCovered: 2 }]);
    expect(revisions[0]!.content).toContain("Earlier we planned a trip to Lisbon");
    await say(host, sessionId, "and the flights?");
    const sent = requestText(model.requests.filter((request) => !/summar|name conversations/i.test(chatSystemText(request))).at(-1)!);
    expect(sent).toContain("Earlier we planned a trip to Lisbon");
    expect(sent).toContain("and the flights?");
    expect(sent).not.toContain("FIRST-QUESTION");
  });

  test("a second compaction with nothing new is refused; after a new turn it carries the first summary forward (revision 2)", async () => {
    const { host, model } = await open();
    const sessionId = await conversation(host);
    await compact(host, sessionId);
    expect(await failure(compact(host, sessionId))).toBe("nothing_to_run");
    await say(host, sessionId, "and the flights?");
    await compact(host, sessionId);
    expect((await host.listSummaries({ caller: ann, sessionId })).items.map((one) => one.revision)).toEqual([2, 1]);
    expect(requestText(model.operationRequests("summarize").at(-1)!)).toContain("<previous_summary>");
  });

  test("instructions reach the operation, and a model that fails changes nothing", async () => {
    const { host, model } = await open();
    const sessionId = await conversation(host);
    model.summary = "not a summary";
    expect(await failure(compact(host, sessionId, ann, "the hotel name"))).toBe("operation_failed");
    expect(chatSystemText(model.operationRequests("summarize")[0]!)).toContain("Make sure to keep: the hotel name");
    expect((await host.listSummaries({ caller: ann, sessionId })).items).toEqual([]);
    model.summary = SUMMARY;
    await compact(host, sessionId);
    expect((await host.listSummaries({ caller: ann, sessionId })).items).toHaveLength(1);
  });

  test("runs on the operation's own settings (operations.compaction): its model and its prompt", async () => {
    const { host, model } = await open();
    const config = SessionConfigSchema.parse({ operations: { compaction: { operations: { context: { executors: [{ endpoint: "chat", model: "test:small" }], prompt: { name: "op_summaries_session", description: "brief", template: "Be brief. Aim at $target_tokens tokens.$update_rule$keep_rule", parameters: [{ name: "target_tokens" }, { name: "update_rule", required: false }, { name: "keep_rule", required: false }] } } } } } });
    await host.withEnv((env) => updateSessionTypeSettings(env, { caller: operator, code: "chat", config }));
    const sessionId = await conversation(host);
    await compact(host, sessionId);
    const request = model.operationRequests("summarize")[0]!;
    expect(request.model).toBe("test:small");
    expect(chatSystemText(request)).toContain("Be brief.");
  });
});

test.each(["invalid response", "unsaved result"])("automatic titles retry after an %s and stop after saving a generated title", async (failureMode) => {
  const model = new RoutedModel();
  model.title = failureMode === "invalid response" ? "not valid JSON" : TITLE;
  let canSave = false;
  const { host } = await open({
    agents: new StaticAgentSource((_session, config, commit) => new AiAgent("agent", {
      model: "test:m", client: model, commit, graph: chatGraph(config),
    })),
    screen: (text) => {
      if (!canSave && text === "Lisbon Trip") throw new Error("Could not save title");
      return text;
    },
  }, { model });
  const sessionId = await newSession(host);
  const scope = { caller: ann, sessionId };
  await host.updateSessionSettings({ ...scope, config: { operations: { title: { enabled: true } } } });
  const settleTitleRuns = async (min: number) => {
    for (let i = 0; i < 100; i += 1) {
      const { items } = await host.listOperationRuns({ ...scope, operation: TITLE_OP });
      if (items.length >= min) return items;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return (await host.listOperationRuns({ ...scope, operation: TITLE_OP })).items;
  };
  const first = await host.generate({ ...scope, message: "Plan the Lisbon trip." });
  await settleTitleRuns(2);
  const attempted = model.operationRequests("title").length;
  expect(attempted).toBeGreaterThan(0);
  expect((await host.getSession(scope)).session.title).toBe("Plan the Lisbon trip");
  canSave = true;
  model.title = TITLE;
  const second = await host.generate({ ...scope, message: "Book the hotel." });
  await settleTitleRuns(3);
  const afterSuccess = model.operationRequests("title").length;
  expect(afterSuccess).toBeGreaterThan(attempted);
  const named = (await host.getSession(scope)).session;
  expect(named.title).toBe("Lisbon Trip");
  model.title = '{"title":"Hotel Booking"}';
  await host.generate({ ...scope, message: "Check flights." });
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(model.operationRequests("title")).toHaveLength(afterSuccess);
  const { items } = await host.listOperationRuns({ ...scope, operation: TITLE_OP });
  expect(new Set(items.map((run) => run.turnId))).toEqual(new Set([first.turn.id, second.turn.id]));
  expect((await host.getSession(scope)).session).toMatchObject({ title: "Lisbon Trip", titleRunId: named.titleRunId });
});

describe("running the title operation by hand", () => {
  test("sets the model's title over a person's, recorded as a manual run the session names", async () => {
    const { host, model } = await open();
    const sessionId = await newSession(host, "Mine");
    await say(host, sessionId, "plan a trip to Lisbon");
    const made = await retitle(host, sessionId);
    expect(made.result).toMatchObject({ text: "Lisbon Trip" });
    expect((await host.getSession({ caller: ann, sessionId })).session).toMatchObject({ title: "Lisbon Trip", titleRunId: made.run.id });
    const run = await host.withEnv((env) => env.uow.operationRuns.get(made.run.id));
    expect(run).toMatchObject({ operation: OPERATIONS["title.generate"].id, trigger: OperationTrigger.Manual, decidedBy: OperationDecidedBy.Executor });
    expect(model.operationRequests("title")).toHaveLength(1);
  });

  test("a person's rename after it is a run that supersedes the model's, and the session names it", async () => {
    const { host } = await open();
    const sessionId = await newSession(host);
    await say(host, sessionId, "plan a trip to Lisbon");
    const made = await retitle(host, sessionId);
    const runId = made.run.id;
    await host.updateSession({ caller: ann, sessionId, title: "Mine again" });
    const { session } = await host.getSession({ caller: ann, sessionId });
    expect(session).toMatchObject({ title: "Mine again" });
    expect(session.titleRunId).not.toBe(runId);
    expect(await host.withEnv((env) => env.uow.operationRuns.get(session.titleRunId as string))).toMatchObject({
      decidedBy: OperationDecidedBy.Person,
      supersedesRunId: runId,
    });
  });

  test("nothing_to_run before the first turn; a model that fails leaves the old title", async () => {
    const { host, model } = await open();
    expect(await failure(retitle(host, await newSession(host, "Old")))).toBe("nothing_to_run");
    const sessionId = await newSession(host, "Old");
    await say(host, sessionId, "plan a trip");
    model.title = "not json";
    expect(await failure(retitle(host, sessionId))).toBe("operation_failed");
    expect((await host.getSession({ caller: ann, sessionId })).session.title).toBe("Old");
  });
});

describe("exportSession", () => {
  const folderOf = (opened: Opened, sessionId: string): string => join(opened.workspaces, sessionId);

  test("writes the markdown transcript under the session's folder, redacted, with a usage footer", async () => {
    const opened = await open();
    const sessionId = await newSession(opened.host);
    await say(opened.host, sessionId, `my key is ${SECRET}, plan a trip`);
    const out = await opened.host.exportSession({ caller: ann, sessionId });
    expect(out.format).toBe("markdown");
    expect(out.path).toBe(join(folderOf(opened, sessionId), `export-2031-05-06-${sessionId.replaceAll("-", "").slice(0, 8)}.md`));
    const text = readFileSync(out.path, "utf8");
    expect(out.bytes).toBe(Buffer.byteLength(text));
    expect(text).toContain("**User**");
    expect(text).toContain("plan a trip");
    expect(text).toContain("**Assistant**");
    expect(text).toContain("_Usage:");
    expect(text).not.toContain(SECRET);
    expect(text).toContain("[redacted]");
  });

  test("the json shape: turns with usage and messages", async () => {
    const opened = await open();
    const sessionId = await conversation(opened.host, 1);
    const out = await opened.host.exportSession({ caller: ann, sessionId, format: "json", name: "notes" });
    expect(out.path).toBe(join(folderOf(opened, sessionId), "notes.json"));
    const data = JSON.parse(readFileSync(out.path, "utf8"));
    expect(data).toMatchObject({ session_id: sessionId, turns: [{ depth: 1, state: "final_answer", usage: { input_tokens: expect.any(Number) }, messages: [{ role: "user" }, { role: "assistant" }] }] });
  });

  test("never overwrites: a taken name gets -2, -3", async () => {
    const opened = await open();
    const sessionId = await conversation(opened.host, 1);
    const names = [];
    for (let n = 0; n < 3; n += 1) {
      names.push((await opened.host.exportSession({ caller: ann, sessionId, name: "notes" })).path.split(/[\\/]/).pop());
    }
    expect(names).toEqual(["notes.md", "notes-2.md", "notes-3.md"]);
    expect(readdirSync(folderOf(opened, sessionId)).sort()).toEqual(names.slice().sort() as string[]);
  });

  test.each([
    ["a parent folder", "../outside"],
    ["a folder", "sub/file"],
    ["a windows folder", "sub\\file"],
    ["a drive", "C:evil"],
    ["a dot file", ".hidden"],
    ["dots", ".."],
    ["a trailing dot", "name."],
    ["too long", "x".repeat(101)],
  ])("a name that is %s is refused, and nothing is written outside", async (_what, name) => {
    const opened = await open();
    const sessionId = await conversation(opened.host, 1);
    expect(await failure(opened.host.exportSession({ caller: ann, sessionId, name }))).toBe("invalid_export_name");
    expect(existsSync(join(opened.workspaces, "outside.md"))).toBe(false);
  });

  test("without a file tool there is no folder: no_workspace", async () => {
    const opened = await open({}, { tools: false });
    const sessionId = await conversation(opened.host, 1);
    expect(await failure(opened.host.exportSession({ caller: ann, sessionId }))).toBe("no_workspace");
  });

  test("a session's folder that already exists (and holds other files) is used as it is", async () => {
    const opened = await open();
    const sessionId = await conversation(opened.host, 1);
    mkdirSync(folderOf(opened, sessionId), { recursive: true });
    writeFileSync(join(folderOf(opened, sessionId), "mine.txt"), "keep");
    await opened.host.exportSession({ caller: ann, sessionId });
    expect(readFileSync(join(folderOf(opened, sessionId), "mine.txt"), "utf8")).toBe("keep");
  });
});

describe("who may use a session", () => {
  test.each([
    ["compact", (host: IHost, sessionId: string, caller: typeof ann) => compact(host, sessionId, caller)],
    ["export", (host: IHost, sessionId: string, caller: typeof ann) => host.exportSession({ caller, sessionId })],
    ["retitle", (host: IHost, sessionId: string, caller: typeof ann) => retitle(host, sessionId, caller)],
  ])("%s: a caller who cannot see the session does not find it", async (_name, call) => {
    const { host } = await open();
    const sessionId = await conversation(host, 1);
    expect(await failure(call(host, sessionId, bob))).toBe("session_not_found");
  });

  test.each([
    ["compact", (host: IHost, sessionId: string, caller: typeof ann) => compact(host, sessionId, caller), "session_forbidden"],
    ["retitle", (host: IHost, sessionId: string, caller: typeof ann) => retitle(host, sessionId, caller), "session_forbidden"],
    ["export", (host: IHost, sessionId: string, caller: typeof ann) => host.exportSession({ caller, sessionId }), undefined],
  ])("%s: a caller who may only view is forbidden, except to export", async (_name, call, expected) => {
    const { host } = await open();
    const sessionId = await conversation(host, 1);
    expect(await failure(call(host, sessionId, AiCallerSchema.parse({ id: "viewer" })))).toBe(expected);
  });
});

describe("the run record: sessions.operations.list, get and run", () => {
  test("a manual run and a person's rename are listed, filtered, and read back with their attempts", async () => {
    const { host } = await open();
    const sessionId = await conversation(host, 1);
    const titled = await retitle(host, sessionId);
    await host.runSessionOperation({ caller: ann, sessionId, operation: TITLE_OP, input: { title: "Mine" } });
    const all = await host.listOperationRuns({ caller: ann, sessionId });
    expect(all.items.map((run) => run.decidedBy).sort()).toEqual([OperationDecidedBy.Executor, OperationDecidedBy.Person]);
    expect(all.items.find((run) => run.decidedBy === OperationDecidedBy.Person)).toMatchObject({ attemptCount: 0, attempts: [], supersedesRunId: titled.run.id });
    expect(titled.run).toMatchObject({ attemptCount: 1, usage: { promptTokens: expect.any(Number) } });
    expect(await host.getOperationRun({ caller: ann, sessionId, runId: titled.run.id })).toMatchObject({ id: titled.run.id, attempts: [{ n: 1, status: "ok" }] });
    const filters: [Parameters<IHost["listOperationRuns"]>[0], number][] = [
      [{ caller: ann, sessionId, operation: TITLE_OP }, 2],
      [{ caller: ann, sessionId, operation: SUMMARY_OP }, 0],
      [{ caller: ann, sessionId, aspect: OPERATIONS["title.generate"].aspect }, 2],
      [{ caller: ann, sessionId, status: "failed" }, 0],
      [{ caller: ann, sessionId, turnId: "no-such-turn" }, 0],
    ];
    for (const [query, count] of filters) {
      expect((await host.listOperationRuns(query)).items).toHaveLength(count);
    }
    const page = await host.listOperationRuns({ caller: ann, sessionId, limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.nextBefore).not.toBeNull();
  });

  test.each([
    ["an id that is not an operation", "no.such", "unknown_operation"],
    ["an operation that runs inside a turn", OPERATIONS["permission.check"].id, "operation_not_runnable"],
  ])("%s is refused", async (_what, operation, code) => {
    const { host } = await open();
    const sessionId = await newSession(host);
    expect(await failure(host.runSessionOperation({ caller: ann, sessionId, operation }))).toBe(code);
  });

  test("a run that is not in the session is not found", async () => {
    const { host } = await open();
    const sessionId = await newSession(host);
    expect(await failure(host.getOperationRun({ caller: ann, sessionId, runId: "run_missing" }))).toBe("operation_run_not_found");
  });

  test("the catalogue lists the six aspects with their operations", async () => {
    const { host } = await open();
    const { aspects } = host.operationCatalogue();
    expect(aspects.map((one) => one.id)).toEqual([...ASPECT_IDS]);
    expect(aspects.flatMap((one) => one.operations.map((operation) => operation.id))).toEqual([...OPERATION_IDS].sort((a, b) => ASPECT_IDS.indexOf(OPERATIONS[a].aspect) - ASPECT_IDS.indexOf(OPERATIONS[b].aspect)));
    expect(aspects.every((one) => one.operations.every((operation) => operation.optionsSchema["type"] === "object"))).toBe(true);
  });
});
