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
  promptContextResolved,
  replaySizes,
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
import { AiAgent } from "@agent-harness/agent/Agent";
import { AiSignalHarness } from "@agent-harness/agent/harness/Port";
import { AiCliHost } from "@agent-harness/agent/harness/cli/Host";
import type { IAiHarnessServices } from "@agent-harness/agent/harness/Services";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { aiHarnessEnd, aiModelStarted, aiModelFinished, aiToolStarted, aiToolEnded } from "@agent-harness/agent/harness/Signals";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { SKILLS_TOOL } from "@agent-harness/agent/tools/BuiltinNames";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { z } from "zod";
import { CodexBinding, PiBinding } from "@agent-harness/harnesses";
import { CodexModelRouteKind } from "@agent-harness/harnesses/codex/Protocol";
import { configureAgentBindings, registryAgent } from "@agent-harness/plugin-agent";
import { agentBindings } from "@agent-harness/host/WaveSixBindings";
import type { Context } from "@agent-harness/kernel";
import { agentContext, user, ScriptedGenerator, answer, toolCall } from "./EngineSupport";

describe("registryAgent", () => {
  function registryContext(seen: { id: string; options: Readonly<Record<string, unknown>> }[] = []): Context {
    configureAgentBindings(agentBindings);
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
      get(this: { harnessRouter: unknown }, name: string) {
        return name === "harnessRouter" ? this.harnessRouter : undefined;
      },
    } as unknown as Context;
  }

  test("forwards native session, cwd, timeline and replay range to the selected harness", async () => {
    const seen: { id: string; options: Readonly<Record<string, unknown>> }[] = [];
    await registryAgent(registryContext(seen), {
      name: "agent",
      model: "fake:model",
      harness: "codex",
      harnessCwd: "/code/repo",
      harnessSessionId: "agent-session",
      harnessTimelineId: "timeline-2",
      harnessResume: "native-thread",
      harnessResumeCwd: "/code/repo",
      harnessReplayHistory: true,
      harnessReplayFromMessageId: "message-7",
      provenance: false,
    });
    expect(seen).toEqual([{
      id: "codex",
      options: {
        cwd: "/code/repo",
        model: "fake:model",
        resume: "native-thread",
        resumeCwd: "/code/repo",
        agentHarnessSessionId: "agent-session",
        agentHarnessTimelineId: "timeline-2",
        replayHistory: true,
        replayFromMessageId: "message-7",
      },
    }]);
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

function replayContext(...args: Parameters<typeof agentContext>) {
  const context = agentContext(...args);
  return { ...context, settings: { ...context.settings, operations: { compaction: { operations: { context: { options: { replay_history: true } } } } } } };
}

describe("conversationPrompt context forwarding", () => {
  const settings = AiResolvedTextSettingsSchema.parse({ modelId: "fake:model", maxOutputTokens: 1024 });

  test.each([
    ["small window", { contextTokens: 10_000 }, false],
    ["large window", { contextTokens: 200_000 }, true],
    ["large provider prompt limit", { maxPromptTokens: 200_000 }, true],
    ["large window with a smaller prompt limit", { contextTokens: 200_000, maxPromptTokens: 10_000 }, false],
    ["large context, of which the reply takes at most half", { contextTokens: 200_000, maxOutputTokens: 190_000 }, true],
    ["unknown window with default settings", undefined, true],
  ] as const)("replays the history that fits the %s", (_name, limits, includesOld) => {
    const old = "Earlier detail. " + "word ".repeat(52_000);
    const context = replayContext([user("old", old), user("recent", "Recent detail."), user("now", "Current request.")], { turnLength: 1 });
    const prompt = conversationPrompt(context, limits);
    expect(prompt.includes("Earlier detail.")).toBe(includesOld);
    expect(prompt).toContain("Recent detail.");
    expect(prompt.endsWith("Current request.")).toBe(true);
  });

  test.each([
    { trigger_mode: "every_tokens" as const, trigger_tokens: 10_000 },
    { trigger_ratio: 0.3 },
  ])("unknown models apply compaction settings to replay %j", (options) => {
    const context = replayContext([user("old", "word ".repeat(60_000)), user("now", "Current request.")], { turnLength: 1 });
    const settings = { ...context.settings, operations: { compaction: { operations: { context: { options } } } } };
    const sizes = replaySizes({ ...context, settings }, undefined);
    expect(sizes.sizeOf(context)).toBeGreaterThan(sizes.limits.trigger);
  });

  test("the current request takes priority over replay on a small model", () => {
    const request = "Current request. " + "word ".repeat(2_000);
    const context = replayContext([user("old", "Earlier detail. " + "word ".repeat(2_000)), user("now", request)], { turnLength: 1 });
    const prompt = conversationPrompt(context, { maxPromptTokens: 4_000, maxOutputTokens: 200 });
    expect(prompt).not.toContain("Earlier detail.");
    expect(prompt.endsWith(request)).toBe(true);
  });

  test.each(["account", "gateway"])("Codex %s bounds replay independently of a large token window", (route) => {
    const current = "Continue the implementation.";
    const context = replayContext([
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
    const context = replayContext([user("old", " a".repeat(3000)), user("now", "<|endoftext|>")], { turnLength: 1 });
    const prompt = conversationPrompt(context, { maxPromptTokens: 3000 });
    expect(prompt).toContain("1 earlier messages are left out");
    expect(prompt.endsWith("<|endoftext|>")).toBe(true);
  });

  test("Codex drops even the omission notice when the current request fills the character limit", () => {
    const current = "x".repeat(1_048_576);
    const context = replayContext([user("old"), user("now", current)], { turnLength: 1 });
    const prompt = new CodexBinding().prompt(context, { contextTokens: 1_050_000 });
    expect(prompt.length).toBe(current.length);
    expect(prompt === current).toBe(true);
  });

  test.each([false, true])("Pi only replays into a new native session (resuming: %s)", (resuming) => {
    const binding = new PiBinding();
    const context = replayContext([user("old", "Earlier detail."), user("now", "Current request.")], { turnLength: 1 });
    const options = { persist: true, ...(resuming ? { resume: "native-session" } : {}) };
    expect(binding.replayRequest(context, undefined, options) === null).toBe(resuming);
    expect(binding.prompt(context, undefined, options).includes("Earlier detail.")).toBe(!resuming);
  });

  test.each([false, true])("Codex account replay follows the native variant (resuming: %s)", (resuming) => {
    const old = user("old", "Earlier detail. " + "word ".repeat(52_000));
    const context = replayContext([old, user("now", "Current request.")], { turnLength: 1 });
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

test.each([
  { name: "computer-use", progressive: false, allowedTools: null },
  { name: "desktop-helper", progressive: true, allowedTools: ["computer_apps"] },
])("external skill $name is suggested without its body or tools until loaded", async ({ name, progressive, allowedTools }) => {
  const skill = AiSkillSchema.parse({ name, allowedTools, description: "Use the desktop", template: "SECRET BODY", directory: "", loading: "on_demand" });
  const runtime = new LocalRuntime();
  runtime.tool({ name: "computer_apps", description: "List apps", input: z.object({}), access: AiToolAccess.Read, run: () => "apps" });
  class Probe extends AiSignalHarness {
    readonly prompts: string[] = [];
    readonly offers: boolean[] = [];
    override async *signals(context: AiAgentContext, step: IAiHarnessServices) {
      this.prompts.push(conversationPrompt(context));
      const host = new AiCliHost(new CodexBinding(), step, [], { context });
      this.offers.push(host.offers("computer_apps"));
      try {
        if (this.prompts.length === 1) {
          const call = toolCall(SKILLS_TOOL, { id: "load-skill", input: { skill_name: skill.name } });
          yield aiModelStarted(step.ids(), context.settings.modelId);
          yield aiModelFinished(call);
          yield aiToolStarted("load-skill");
          yield aiToolEnded("load-skill", await host.call(SKILLS_TOOL, { skill_name: skill.name }, "load-skill"));
        }
        yield aiHarnessEnd(AiTurnOutcome.Completed);
      } finally {
        await host.aclose();
      }
    }
  }
  const harness = new Probe();
  const agent = new AiAgent("probe", { model: "test:m", client: new ScriptedGenerator(answer("unused")), tools: runtime, skills: [skill], progressive, harness, settings: { operations: { catalogue: { enabled: true, options: { skip_when_at_most: 1 } } } } });
  const first = await agent.request("list desktop apps");
  await agent.request("list again", { previous: first });
  expect(harness.prompts[0]).toContain(`Skills that may fit this request:
- ${name}: Use the desktop`);
  expect(harness.prompts[0]).not.toContain("SECRET BODY");
  expect(harness.offers).toEqual([false, true]);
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

  test.each([false, true])("earlier attachments resolve only with replay enabled (%s)", async (replayHistory) => {
    const base = agentContext([attached, user("now", "Current request")], { turnLength: 1 });
    const context = { ...base, settings: { ...base.settings, operations: { compaction: { options: { replay_history: replayHistory } } } } };
    const calls: string[] = [];
    const resolved = await promptContextResolved(context, { resolve: async (ref, capabilities) => {
      calls.push(ref.source.fileId);
      return inlined.resolve(ref, capabilities);
    } });
    expect(calls).toEqual(replayHistory ? ["file_1"] : []);
    expect(resolved.messages[0]!.content[1]?.kind).toBe(replayHistory ? "text" : "file");
    expect(resolved.turn.messages[0]?.id).toBe("now");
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
