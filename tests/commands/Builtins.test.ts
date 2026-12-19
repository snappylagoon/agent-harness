import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { AiCallerSchema, OPERATIONS } from "@agent-harness/core";
import { CommandKind, CommandOrigin, bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { ClientAction, DEFAULT_COMMAND_POLICY, ResolutionKind, buildCatalogue, resolveCommand } from "@agent-harness/plugin-commands";

// The built-in domains (docs/COMMANDS.md, "The built-in commands"): each action calls the host's public methods with the caller's identity and
// nothing else; each client command names the action the app maps; the ones that destroy ask for confirmation.

const DOMAINS = ["Sessions", "Turns", "Memory", "Files", "Models", "Debug", "Client"] as const;
const ann = AiCallerSchema.parse({ id: "ann" });
const SESSION = "s-1";
const TITLE = OPERATIONS["title.generate"].id;
const SUMMARY = OPERATIONS["summaries.session"].id;

let kernel: IKernel;

beforeAll(async () => {
  kernel = await bootHarness({ plugins: DOMAINS.map((name) => ({ id: `commands-${name.toLowerCase()}`, module: `@agent-harness/plugin-commands/${name}` })) as never });
});
afterAll(async () => {
  await kernel.dispose();
});

type Call = readonly [method: string, input: Record<string, unknown>];

/** A host that records what an action asks of it, and answers what the commands read. */
function fakeHost(calls: Call[], extra: Record<string, unknown> = {}) {
  const record = (method: string, answer: unknown = {}) => async (input: Record<string, unknown>) => {
    calls.push([method, input]);
    return answer;
  };
  return {
    getSession: record("getSession", { session: { id: SESSION, title: "t", state: "active", labels: { team: "a" } }, head: { id: "t-1", state: "failed" }, turnCount: 1 }),
    updateSession: record("updateSession"),
    deleteSession: record("deleteSession", { deleted: true }),
    getTurn: record("getTurn", { messages: [{ id: "m-user", message: { role: { value: "user" } } }, { id: "m-answer", message: { role: { value: "assistant" } } }] }),
    branchFromMessage: record("branchFromMessage", { session: { id: "s-2", title: null }, copiedTurns: 1 }),
    startRegenerate: record("startRegenerate", { turn: { id: "t-2" } }),
    cancelTurn: record("cancelTurn", { turn: { id: "t-1", state: "canceled" } }),
    steer: record("steer", { queued: true }),
    listPendingApprovals: record("listPendingApprovals", [{ askId: "a-1", tool: "file_write", title: "Write a file", raisedSessionId: SESSION }]),
    answerApproval: record("answerApproval"),
    updateSessionSettings: record("updateSessionSettings", { changed: true }),
    addMemory: record("addMemory", { memory: { statement: "x" } }),
    listMemory: record("listMemory", { items: [{ id: "f-1", statement: "Lives in Lisbon" }, { id: "f-2", statement: "Likes tea" }] }),
    removeMemory: record("removeMemory", { removed: true }),
    sessionWorkspace: record("sessionWorkspace", { path: "/work/s-1", exists: true }),
    runSessionOperation: async (input: Record<string, unknown>) => {
      calls.push(["runSessionOperation", input]);
      return input["operation"] === SUMMARY
        ? { run: { id: "run-1" }, result: { tokensBefore: 12_400, tokensAfter: 3_100, replacedMessages: 9 } }
        : { run: { id: "run-2" }, result: { text: (input["input"] as { title?: string } | undefined)?.title ?? "Trip to Lisbon" } };
    },
    exportSession: record("exportSession", { path: "/work/s-1/export-2031-05-06-s-1.md", bytes: 2048, format: "markdown" }),
    ...extra,
  };
}

const catalogue = () => buildCatalogue(kernel.root.commands.list().map(({ id, entry, owner }) => ({ id, entry, plugin: owner ?? null })));

async function run(command: string, args: string, host: ReturnType<typeof fakeHost>) {
  const resolved = resolveCommand({ name: command, arguments: args, catalogue: catalogue(), policy: DEFAULT_COMMAND_POLICY, permits: () => true, confirmed: true });
  if (resolved.kind !== ResolutionKind.Resolved || resolved.plan.kind !== CommandKind.Action) {
    throw new Error(`/${command} did not resolve to an action: ${resolved.kind}`);
  }
  return await resolved.plan.handler(resolved.plan.values, { sessionId: SESSION, caller: ann, host });
}

describe("every action runs through the host's methods with the caller's identity", () => {
  test.each<[command: string, args: string, called: Call, says: RegExp]>([
    ["rename", "A new title", ["runSessionOperation", { operation: TITLE, input: { title: "A new title" } }], /Renamed/],
    ["archive", "", ["updateSession", { state: "closed" }], /Archived/],
    ["restore", "", ["updateSession", { state: "active" }], /Restored/],
    ["delete", "", ["deleteSession", {}], /Deleted/],
    ["label", "env=prod", ["updateSession", { labels: { team: "a", env: "prod" } }], /Label env/],
    ["branch", "", ["branchFromMessage", { messageId: "m-answer" }], /Branched into session s-2/],
    ["regenerate", "", ["startRegenerate", { turnId: "t-1" }], /Answering again/],
    ["retry", "", ["startRegenerate", { turnId: "t-1" }], /Trying again/],
    ["stop", "", ["cancelTurn", {}], /Stopped/],
    ["steer", "use the cache", ["steer", { message: "use the cache", mode: "inject" }], /Queued/],
    ["approve", "", ["answerApproval", { askId: "a-1", approved: true }], /Approved: Write a file/],
    ["deny", "", ["answerApproval", { askId: "a-1", approved: false }], /Turned down/],
    ["model", "bedrock-eu:claude", ["updateSession", { labels: { team: "a", model: "bedrock-eu:claude" } }], /Model set/],
    ["reasoning", "high", ["updateSession", { labels: { team: "a", reasoning: "high" } }], /Reasoning set/],
    ["limits", "steps 7", ["updateSessionSettings", { config: { agent: { budget: { maxSteps: 7 } } } }], /after 7 steps/],
    ["limits", "steps off", ["updateSessionSettings", { config: { agent: { budget: { maxSteps: null } } } }], /No limit/],
    ["approvals", "write", ["updateSessionSettings", { config: { agent: { approvals: { autoApprove: "write" } } } }], /read or write/],
    ["approvals", "ask", ["updateSessionSettings", { config: { agent: { approvals: { autoApprove: null } } } }], /asks first/],
    ["remember", "I prefer short answers", ["addMemory", { kind: "fact", statement: "I prefer short answers" }], /Remembered/],
    ["forget", "lisbon", ["removeMemory", { memoryId: "f-1" }], /Forgotten/],
    ["pwd", "", ["sessionWorkspace", {}], /\/work\/s-1/],
    ["rename", "", ["runSessionOperation", { operation: TITLE }], /Renamed to "Trip to Lisbon"/],
    ["compact", "", ["runSessionOperation", { operation: SUMMARY }], /^Compacted: 12\.4k -> 3\.1k tokens$/],
    ["compact", "keep the API names", ["runSessionOperation", { operation: SUMMARY, input: { guidance: "keep the API names" } }], /Compacted/],
    ["export", "", ["exportSession", { format: "markdown" }], /Exported to .*export-2031-05-06-s-1\.md \(2\.0k bytes\)/],
    ["export", "json", ["exportSession", { format: "json" }], /Exported/],
    ["export", "md notes", ["exportSession", { format: "markdown", name: "notes" }], /Exported/],
    ["export", "json my report", ["exportSession", { format: "json", name: "my report" }], /Exported/],
    ["export", "notes", ["exportSession", { format: "markdown", name: "notes" }], /Exported/],
  ])("/%s %s", async (command, args, [method, input], says) => {
    const calls: Call[] = [];
    const outcome = await run(command, args, fakeHost(calls));
    expect(outcome).toMatchObject({ ok: true, message: expect.stringMatching(says) });
    const made = calls.find(([name]) => name === method);
    expect(made?.[1]).toMatchObject({ caller: ann, sessionId: SESSION, ...input });
    expect(calls.every(([, one]) => one["caller"] === ann)).toBe(true);
  });

  test.each<[command: string, args: string, says: RegExp]>([
    ["label", "novalue", /key and a value/],
    ["limits", "steps 0", /whole number/],
    ["forget", "zebra", /No fact/],
    ["forget", "i", /2 facts say that/],
  ])("/%s %s is refused in words, and changes nothing", async (command, args, says) => {
    const calls: Call[] = [];
    const outcome = await run(command, args, fakeHost(calls));
    expect(outcome).toMatchObject({ ok: false, message: expect.stringMatching(says) });
    expect(calls.map(([name]) => name).filter((name) => !["getSession", "listMemory"].includes(name))).toEqual([]);
  });

  // the refusals that say what to do first are answered in words; any other error goes on (below)
  test.each([
    ["compact", "nothing_to_run", "there is nothing to summarise yet"],
    ["compact", "session_busy", "a turn is running"],
    ["rename", "operation_failed", "the title could not be made"],
    ["export", "no_workspace", "no working folder"],
    ["export", "invalid_export_name", "plain file name"],
  ])("/%s with the engine's %s is a message, not an error", async (command, code, message) => {
    const refusal = Object.assign(new Error(message), { code });
    const reject = async () => Promise.reject(refusal);
    const host = fakeHost([], { runSessionOperation: reject, exportSession: reject });
    expect(await run(command, "", host)).toMatchObject({ ok: false, message });
  });

  test("/approve with nothing waiting says so", async () => {
    const outcome = await run("approve", "", fakeHost([], { listPendingApprovals: async () => [] }));
    expect(outcome).toMatchObject({ ok: false, message: "Nothing is waiting for approval." });
  });

  test("/retry of a turn that did not fail is refused", async () => {
    const host = fakeHost([], { getSession: async () => ({ session: { id: SESSION, title: null, state: "active", labels: {} }, head: { id: "t-1", state: "final_answer" }, turnCount: 1 }) });
    expect(await run("retry", "", host)).toMatchObject({ ok: false });
  });

  test("an error of the host (the engine's refusal of a widening) reaches the caller unchanged", async () => {
    const refusal = Object.assign(new Error("the type does not allow it"), { code: "session_settings_forbidden" });
    const host = fakeHost([], { updateSessionSettings: async () => Promise.reject(refusal) });
    await expect(run("approvals", "delete", host)).rejects.toBe(refusal);
  });
});

describe("the catalogue of the built-ins", () => {
  const rows = () => kernel.root.commands.list();

  test("every command is marked builtin, and the delete, forget and archive commands ask for confirmation", () => {
    expect(rows().every((row) => row.entry.origin === CommandOrigin.Builtin)).toBe(true);
    expect(rows().filter((row) => row.entry.confirm === true).map((row) => row.id).sort()).toEqual(["archive", "delete", "forget"]);
  });

  test("the kinds follow the inventory: the client commands name an action, the actions a handler, /delegate a template", () => {
    for (const { id, entry } of rows()) {
      const body = entry.kind === CommandKind.Client ? entry.clientAction : entry.kind === CommandKind.Action ? entry.handler : entry.template;
      expect([id, body !== undefined]).toEqual([id, true]);
    }
    expect(rows().filter((row) => row.entry.kind === CommandKind.Prompt).map((row) => row.id)).toEqual(["delegate"]);
    expect(kernel.root.commands.get("pwd")?.kind).toBe(CommandKind.Action);
    expect(kernel.root.commands.get("queue")?.clientAction).toBe(ClientAction.OpenQueue);
  });

  test.each(["rename", "archive", "restore", "delete", "branch", "label", "regenerate", "retry", "new", "edit", "resume", "stop", "steer", "approve", "deny", "queue", "context", "cost", "usage", "model", "reasoning", "limits", "approvals", "settings", "remember", "forget", "memory", "labels", "attach", "files", "workspace", "pwd", "delegates", "skills", "tools", "plugins", "trace", "doctor", "explain", "help", "theme", "sidebar", "version", "test-chat-messages", "search", "delegate", "compact", "export"])("/%s is there", (name) => {
    expect(kernel.root.commands.has(name)).toBe(true);
  });

  test("a deployment that leaves a domain out has none of its commands", async () => {
    const without = await bootHarness({ plugins: [{ id: "only", module: "@agent-harness/plugin-commands/Client" }] as never });
    try {
      expect(without.root.commands.ids().sort()).toEqual(["help", "search", "sidebar", "test-chat-messages", "theme", "version"]);
    } finally {
      await without.dispose();
    }
  });
});
