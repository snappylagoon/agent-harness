import { describe, expect, test } from "bun:test";

import {
  AiAgentContextSchema,
  AiSkillSchema,
  AiTurnContextSchema,
  AiTurnSpendSchema,
  aiMessageWithTurnNotes,
  conversationPrompt,
} from "@agent-harness/agent";
import { AiResolvedTextSettingsSchema, AiRole, aiMessageFromText } from "@agent-harness/core";
import { registryAgent } from "@agent-harness/plugin-agent/Host";
import type { Context } from "@agent-harness/kernel";

describe("registryAgent harness cwd", () => {
  test.each([
    ["harnessCwd wins over workspace", { workspace: "/proj/root", harnessCwd: "/code/repo" }, "/code/repo"],
    ["workspace is used when harnessCwd is absent", { workspace: "/proj/root" }, "/proj/root"],
    ["falls back to process.cwd() when neither is set", {}, process.cwd()],
  ])("%s", async (_label, spec, expectedCwd) => {
    const seen: { id: string; options: Readonly<Record<string, unknown>> }[] = [];
    const ctx = {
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
      get: () => undefined,
    } as unknown as Context;

    await registryAgent(ctx, {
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
