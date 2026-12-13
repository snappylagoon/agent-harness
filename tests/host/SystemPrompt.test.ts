import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registryAgentSource } from "@agent-harness/host";
import { SYSTEM_PROMPT_APPEND_FILE, SYSTEM_PROMPT_FILE, readSystemPrompt } from "@agent-harness/host";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { FILES } from "../support/FileTools";

// The system prompt as files (docs/SYSTEM_PROMPT.md): the shipped one, the person's replacement, their addition, read again for every turn.

const dirs: string[] = [];
const kernels: IKernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "system-prompt-"));
  dirs.push(dir);
  return dir;
};
const put = (dir: string, name: string, text: string): string => {
  writeFileSync(join(dir, name), text);
  return join(dir, name);
};

describe("readSystemPrompt", () => {
  test("is null with no source, and with files that are missing or only white space", () => {
    const dir = folder();
    put(dir, SYSTEM_PROMPT_FILE, "  \n\t");
    expect(readSystemPrompt(undefined)).toBeNull();
    expect(readSystemPrompt({})).toBeNull();
    expect(readSystemPrompt({ file: join(dir, "missing.md"), dir })).toBeNull();
  });

  test.each([
    ["the shipped file alone", { shipped: "SHIPPED" }, "SHIPPED"],
    ["the person's file replaces the shipped one", { shipped: "SHIPPED", mine: "MINE" }, "MINE"],
    ["an addition goes after the shipped file", { shipped: "SHIPPED", added: "ADDED" }, "SHIPPED\n\nADDED"],
    ["an addition goes after the person's file", { shipped: "SHIPPED", mine: "MINE", added: "ADDED" }, "MINE\n\nADDED"],
    ["an addition alone is the prompt", { added: "ADDED" }, "ADDED"],
    ["an empty file of the person's leaves the shipped one", { shipped: "SHIPPED", mine: "   " }, "SHIPPED"],
  ])("%s", (_name, files: { shipped?: string; mine?: string; added?: string }, expected) => {
    const shipped = folder();
    const dir = folder();
    const source = {
      ...(files.shipped === undefined ? {} : { file: put(shipped, "system_prompt.md", files.shipped) }),
      dir,
    };
    if (files.mine !== undefined) {
      put(dir, SYSTEM_PROMPT_FILE, files.mine);
    }
    if (files.added !== undefined) {
      put(dir, SYSTEM_PROMPT_APPEND_FILE, files.added);
    }
    expect(readSystemPrompt(source)).toBe(expected);
  });

  test("a folder where a file should be is skipped, not raised", () => {
    const dir = folder();
    expect(readSystemPrompt({ file: dir })).toBeNull();
  });
});

describe("the agent's instructions", () => {
  /** The agent source of a host with these files; `instructionsNow` builds the agent again, as each turn does, and reads its instructions. */
  async function agentWith(source: Parameters<typeof registryAgentSource>[2], own?: string): Promise<() => Promise<string | null>> {
    const kernel = await bootHarness({
      plugins: [
        { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["ok"] } },
        { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
        { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
        { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: folder(), tools: [...FILES] } },
      ] as never,
    });
    kernels.push(kernel);
    const agents = registryAgentSource(kernel.root, { model: "fake:scripted", ...(own === undefined ? {} : { instructions: own }) }, source);
    return async () => {
      const built = await agents.agentFor({ id: "11111111-1111-4111-8111-111111111111" } as never, {} as never, { runtime: null, commit: async () => undefined } as never);
      const agent = ((built as { agent?: unknown }).agent ?? built) as { agentDefaults?: { instructions?: string | null } };
      return agent.agentDefaults?.instructions ?? null;
    };
  }

  test("are the prompt files, then the agent's own, and an edit applies to the next turn", async () => {
    const shipped = folder();
    const dir = folder();
    const file = put(shipped, "system_prompt.md", "SHIPPED PROMPT");
    const instructionsNow = await agentWith({ file, dir }, "OWN INSTRUCTIONS");
    expect(await instructionsNow()).toBe("SHIPPED PROMPT\n\nOWN INSTRUCTIONS");
    put(dir, SYSTEM_PROMPT_APPEND_FILE, "A RULE OF MINE");
    expect(await instructionsNow()).toBe("SHIPPED PROMPT\n\nA RULE OF MINE\n\nOWN INSTRUCTIONS");
    put(dir, SYSTEM_PROMPT_FILE, "MY PROMPT");
    expect(await instructionsNow()).toBe("MY PROMPT\n\nA RULE OF MINE\n\nOWN INSTRUCTIONS");
  });

  test("with no prompt files the agent's own instructions are untouched", async () => {
    const instructionsNow = await agentWith({ dir: folder() }, "OWN INSTRUCTIONS");
    expect(await instructionsNow()).toBe("OWN INSTRUCTIONS");
  });
});

describe("the shipped prompt", () => {
  const text = readFileSync(join(import.meta.dir, "../../config/system_prompt.md"), "utf8");

  test("exists, says who the assistant is, and names the tools and skills it points to", () => {
    expect(existsSync(join(import.meta.dir, "../../config/system_prompt.md"))).toBe(true);
    expect(text).toMatch(/^You are an assistant running inside Agent Harness/);
    for (const name of ["mcp_install", "skill_create", "bash", "ask_user_question", "agha-add-mcp", "agha-add-skill", "agha-edit-ui", "agha-edit-core", "agha-edit-models", "agha-edit-prompts"]) {
      expect(text).toContain(`\`${name}\``);
    }
  });
});
