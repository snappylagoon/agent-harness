import { describe, expect, test } from "bun:test";

import {
  AiAgentContextSchema,
  AiSkillSchema,
  AiTurnContextSchema,
  AiTurnSpendSchema,
  aiMessageWithTurnNotes,
  continuedConversationPromptResolved,
  conversationPrompt,
  conversationPromptResolved,
} from "@agent-harness/agent";
import {
  AiErrorCode,
  AiMessageSchema,
  AiResolvedTextSettingsSchema,
  AiRole,
  aiMessageFromText,
  storedFileError,
  storedFileTextPart,
  type IAiFileResolver,
} from "@agent-harness/core";
import { CodexBinding } from "@agent-harness/harnesses";
import { CodexModelRouteKind } from "@agent-harness/harnesses/codex/Protocol";
import type { Compact } from "@agent-harness/agent/default/nodes/Operations";
import { registryAgent } from "@agent-harness/plugin-agent/Host";
import type { Context } from "@agent-harness/kernel";
import { agentContext, user } from "./EngineSupport";

describe("registryAgent", () => {
  function registryContext(seen: { id: string; options: Readonly<Record<string, unknown>> }[] = []): Context {
    return {
      harnessRouter: {
        harnessFor: async (id: string, options: Readonly<Record<string, unknown>>) => {
          seen.push({ id, options });
          return null;
        },
        route: (id: string) => ({ id }),
      },
      models: { get: () => undefined, list: () => [] },
      providers: { get: () => undefined, list: () => [] },
      tools: { ids: () => [], get: () => undefined, list: () => [] },
      skills: { list: () => [] },
      prompts: { get: () => undefined, list: () => [] },
      effect: () => undefined,
      get: () => undefined,
    } as unknown as Context;
  }

  test("a failed model lookup uses the registry agent's fixed compaction setting", async () => {
    const agent = await registryAgent(registryContext(), {
      name: "agent",
      model: "fake:model",
      provenance: false,
      settings: { operations: { compaction: { options: { summarize_over_tokens: 180_000 } } } },
    });
    const node = agent.graph.nodes.get("compaction") as Compact;
    expect(await node.summarizer.threshold(agentContext(), agent.generator)).toBe(180_000);
  });

  test.each([
    ["harnessCwd wins over workspace", { workspace: "/proj/root", harnessCwd: "/code/repo" }, "/code/repo"],
    ["workspace is used when harnessCwd is absent", { workspace: "/proj/root" }, "/proj/root"],
    ["falls back to process.cwd() when neither is set", {}, process.cwd()],
  ])("%s", async (_label, spec, expectedCwd) => {
    const seen: { id: string; options: Readonly<Record<string, unknown>> }[] = [];
    await registryAgent(registryContext(seen), {
      name: "agent",
      model: "fake:model",
      harness: "codex",
      provenance: false,
      ...spec,
    });

    expect(seen).toEqual([{ id: "codex", options: { cwd: expectedCwd, model: "fake:model" } }]);
  });
});

describe("conversationPrompt context forwarding", () => {
  const settings = AiResolvedTextSettingsSchema.parse({ modelId: "fake:model", maxOutputTokens: 1024 });

  test.each([
    ["small window", { contextTokens: 10_000 }, false],
    ["large window", { contextTokens: 200_000 }, true],
    ["large provider prompt limit", { maxPromptTokens: 200_000 }, true],
    ["large window with a smaller prompt limit", { contextTokens: 200_000, maxPromptTokens: 10_000 }, false],
    ["large context with most of it reserved for the reply", { contextTokens: 200_000, maxOutputTokens: 190_000 }, false],
    ["unknown window with default settings", undefined, true],
  ] as const)("replays the history that fits the %s", (_name, limits, includesOld) => {
    const old = "Earlier detail. " + "word ".repeat(52_000);
    const context = agentContext([user("old", old), user("recent", "Recent detail."), user("now", "Current request.")], { turnLength: 1 });
    const prompt = conversationPrompt(context, limits);
    expect(prompt.includes("Earlier detail.")).toBe(includesOld);
    expect(prompt).toContain("Recent detail.");
    expect(prompt.endsWith("Current request.")).toBe(true);
  });

  test.each([
    { summarize_over_tokens: 10_000 },
    { over_ratio: 0.3 },
  ])("unknown models apply compaction settings to replay %j", (options) => {
    const context = agentContext([user("old", "word ".repeat(60_000)), user("now", "Current request.")], { turnLength: 1 });
    const settings = { ...context.settings, operations: { compaction: { options } } };
    expect(conversationPrompt({ ...context, settings })).toContain("1 earlier messages are left out");
  });

  test("the current request takes priority over replay on a small model", () => {
    const request = "Current request. " + "word ".repeat(2_000);
    const context = agentContext([user("old", "Earlier detail. " + "word ".repeat(1_000)), user("now", request)], { turnLength: 1 });
    const prompt = conversationPrompt(context, { maxPromptTokens: 4_000, maxOutputTokens: 200 });
    expect(prompt).not.toContain("Earlier detail.");
    expect(prompt.endsWith(request)).toBe(true);
  });

  test.each(["account", "gateway"])("Codex %s bounds replay independently of a large token window", (route) => {
    const current = "Continue the implementation.";
    const context = agentContext([
      user("old", "oldest " + "word ".repeat(120_000)),
      user("recent", "recent " + "word ".repeat(100_000)),
      user("now", current),
    ], { turnLength: 1 });
    const limits = { contextTokens: 1_050_000, maxPromptTokens: 922_000 };
    const prompt = new CodexBinding().prompt(context, route === "account" ? undefined : limits, {
      codexRoute: { kind: CodexModelRouteKind.Account, modelId: "gpt-6.3-astra" },
    });
    expect(prompt.length).toBeLessThanOrEqual(1_048_576);
    expect(prompt).toContain("1 earlier messages are left out");
    expect(prompt).toContain("recent ");
    expect(prompt.endsWith(current)).toBe(true);
    expect(conversationPrompt(context, limits)).toContain("oldest ");
  });

  test("all CLI replay tokenizes dense input and treats special token spellings as literal text", () => {
    const context = agentContext([user("old", " a".repeat(3000)), user("now", "<|endoftext|>")], { turnLength: 1 });
    const prompt = conversationPrompt(context, { maxPromptTokens: 3000 });
    expect(prompt).toContain("1 earlier messages are left out");
    expect(prompt.endsWith("<|endoftext|>")).toBe(true);
  });

  test("Codex drops even the omission notice when the current request fills the character limit", () => {
    const current = "x".repeat(1_048_576);
    const context = agentContext([user("old"), user("now", current)], { turnLength: 1 });
    const prompt = new CodexBinding().prompt(context, { contextTokens: 1_050_000 });
    expect(prompt.length).toBe(current.length);
    expect(prompt === current).toBe(true);
  });

  test.each([false, true])("Codex account replay follows the native variant (resuming: %s)", (resuming) => {
    const old = user("old", "Earlier detail. " + "word ".repeat(52_000));
    const context = agentContext([old, user("now", "Current request.")], { turnLength: 1 });
    const prompt = new CodexBinding().prompt(context, undefined, {
      codexRoute: { kind: CodexModelRouteKind.Account, modelId: "gpt-6-luna" },
      ...(resuming ? { resume: "native-thread" } : {}),
    });
    expect(prompt.includes("Earlier detail.")).toBe(!resuming);
    expect(prompt.endsWith("Current request.")).toBe(true);
  });

  test("includes inline skills (and skips on-demand skills) plus active turn notes across turns", () => {
    const turn1User = aiMessageWithTurnNotes(
      aiMessageFromText(AiRole.USER, "Check git status", { id: "u1" }),
      [],
      [
        { name: "project", text: 'You work in the project "my-repo". Its repos: my-repo: /code/my-repo.', idle: false },
        { name: "git", text: "repo: my-repo (/code/my-repo)\n  branch: main", idle: false },
      ],
    );
    const turn1Assistant = aiMessageFromText(AiRole.ASSISTANT, "On branch main.", { id: "a1" });
    const turn2User = aiMessageWithTurnNotes(
      aiMessageFromText(AiRole.USER, "Create worktrees for this project", { id: "u2" }),
      [turn1User, turn1Assistant],
      [
        { name: "project", text: 'You work in the project "my-repo". Its repos: my-repo: /code/my-repo.', idle: false },
        { name: "git", text: "repo: my-repo (/code/my-repo)\n  branch: feat/worktrees", idle: false },
      ],
    );

    const context = AiAgentContextSchema.parse({
      system: aiMessageFromText(AiRole.SYSTEM, "Base instructions", { id: "sys" }),
      messages: [turn1User, turn1Assistant, turn2User],
      tools: [],
      settings,
      conversationId: "conv1",
      skills: [
        AiSkillSchema.parse({ name: "workspace", description: "Working folder", template: "Your working folder is /code/my-repo.", directory: "", loading: "inline" }),
        AiSkillSchema.parse({ name: "on-demand-only", description: "Later", template: "Should not be inlined", directory: "", loading: "on_demand" }),
      ],
      turn: AiTurnContextSchema.parse({
        turnId: "t2",
        messages: [turn2User],
        settings,
        spend: AiTurnSpendSchema.parse({}),
        startedAt: new Date("2026-12-18T00:00:00Z"),
      }),
    });

    const prompt = conversationPrompt(context);
    expect(prompt).toContain("Instructions:\nBase instructions\n\nYour working folder is /code/my-repo.");
    expect(prompt).not.toContain("Should not be inlined");
    expect(prompt).toContain('<note name="project">\nYou work in the project "my-repo". Its repos: my-repo: /code/my-repo.\n</note>');
    expect(prompt).toContain('<note name="git">\nrepo: my-repo (/code/my-repo)\n  branch: feat/worktrees\n</note>');
    expect(prompt).not.toContain("branch: main");
    expect(prompt.endsWith("Create worktrees for this project")).toBe(true);
  });
});

describe("conversationPrompt with a stored text attachment", () => {
  const attached = AiMessageSchema.parse({
    id: "u1",
    role: AiRole.USER,
    content: [
      { kind: "text", text: "read [pasted-text.txt](attachment:file_1)" },
      {
        kind: "file",
        mediaType: "text/plain",
        name: "pasted-text",
        source: { kind: "stored_file", fileId: "file_1", sha256: "a".repeat(64) },
      },
    ],
  });
  const context = agentContext([attached], { turnLength: 1 });
  const inlined: IAiFileResolver = {
    async resolve(ref, capabilities) {
      return storedFileTextPart({ name: "pasted-text.txt", mediaType: ref.mediaType }, "pasted fixture", capabilities);
    },
  };
  const fileBlock = '<file name="pasted-text.txt" media_type="text/plain">\npasted fixture\n</file>';

  test("the text is inlined, the link token names the file, and the stored message keeps its reference", async () => {
    const prompt = await conversationPromptResolved(context, { files: inlined });
    expect(prompt).toContain(`read pasted-text.txt\n${fileBlock}`);
    expect(prompt).not.toContain("](attachment:file_1)");
    expect(context.messages[0]!.content[1]).toMatchObject({ kind: "file", source: { kind: "stored_file", fileId: "file_1" } });
    expect(conversationPrompt(context)).not.toContain(fileBlock);
  });

  test("the continued prompt inlines it too", async () => {
    const prompt = await continuedConversationPromptResolved(context, { files: inlined });
    expect(prompt).toBe(`read pasted-text.txt\n${fileBlock}`);
  });

  test("an unreadable file keeps its link and a short note instead of failing the turn", async () => {
    const missing: IAiFileResolver = {
      async resolve(ref) {
        return storedFileError(AiErrorCode.FileNotFound, `no file ${ref.source.fileId} in this session`);
      },
    };
    const prompt = await conversationPromptResolved(context, { files: missing });
    expect(prompt).toContain("read [pasted-text.txt](attachment:file_1)");
    expect(prompt).toContain('[attachment "pasted-text" was not inlined: no file file_1 in this session]');
    expect(prompt).not.toContain("<file name=");
  });

  test("a resolver that throws degrades the same way", async () => {
    const broken: IAiFileResolver = {
      async resolve() {
        throw new Error("file store is down");
      },
    };
    const prompt = await conversationPromptResolved(context, { files: broken });
    expect(prompt).toContain("read [pasted-text.txt](attachment:file_1)");
    expect(prompt).toContain('[attachment "pasted-text" was not inlined: file store is down]');
  });
});
