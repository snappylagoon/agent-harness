import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiSkillSchema, aiSkillInvoke } from "@agent-harness/agent";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { skillShell } from "@agent-harness/plugin-skills";

// Dynamic context (docs/specs/SKILLS_AND_MARKETPLACE_PLAN.md, S7): `!`command`` in a skill body runs only where the deployment allows it.

const dirs: string[] = [];
const kernels: IKernel[] = [];

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const literal = (body: string) => AiSkillSchema.parse({ name: "s", template: body.replaceAll("$", "$$$$"), directory: "/skills/s" });

describe("a skill body with commands", () => {
  const seen: string[] = [];
  const shell = (command: string, cwd: string): string => {
    seen.push(`${cwd}|${command}`);
    return `<${command}>\n`;
  };

  test.each<[what: string, body: string, expected: string]>([
    ["an inline command is replaced by its output", "Branch: !`git branch`.", "Branch: <git branch>."],
    ["a fenced block is one command", "Status:\n```!\ngit status\n```\nend", "Status:\n<git status>\nend"],
    ["the skill's folder and the session are filled in", "!`run ${CLAUDE_SKILL_DIR}/go ${CLAUDE_SESSION_ID}`", "<run /skills/s/go ses_1>"],
    ["an argument never reaches a command", "!`echo $ARGUMENTS` and $ARGUMENTS", "<echo $ARGUMENTS> and typed text"],
  ])("%s", (_what, body, expected) => {
    expect(aiSkillInvoke(literal(body), { arguments: "typed text", sessionId: "ses_1", shell })).toBe(expected);
  });

  test("a command runs in the skill's folder", () => {
    seen.length = 0;
    aiSkillInvoke(literal("!`x`"), { shell });
    expect(seen).toEqual(["/skills/s|x"]);
  });

  test("a refusal becomes a line that says so", () => {
    const refusing = (): string => {
      throw new Error("not allowed");
    };
    expect(aiSkillInvoke(literal("a !`x` b"), { shell: refusing })).toBe("a [command not run: not allowed] b");
  });

  test("with no shell nothing runs and the body says so", () => {
    expect(aiSkillInvoke(literal("a !`x y` b"))).toBe("a [command not run, dynamic commands are off: x y] b");
  });
});

describe("the runner a deployment gives", () => {
  const run = skillShell({ allow: ['bun -e "console.log(*)"', "bun --version"], timeoutMs: 3000, maxChars: 30 });

  test("runs an allowed command without a shell and returns its output", () => {
    expect(run('bun -e "console.log(40+2)"', tmpdir()).trim()).toBe("42");
  });

  test.each([
    ["a command that is not allowed", "git status", "is not one of the dynamic commands"],
    ["an allowed one with something chained on", 'bun --version; echo hi', "is not one of the dynamic commands"],
    ["a command that fails", 'bun -e "console.log(process.exit(3))"', "exited with 3"],
  ])("refuses %s", (_what, command, why) => {
    expect(() => run(command, tmpdir())).toThrow(why);
  });

  test("cuts an output past the cap", () => {
    const out = run('bun -e "console.log(\'x\'.repeat(100))"', tmpdir());
    expect(out).toContain("[... output cut at 30 characters]");
  });

  test("stops a command that does not end", () => {
    const slow = skillShell({ allow: ["bun *"], timeoutMs: 300 });
    expect(() => slow('bun -e "await Bun.sleep(5000)"', tmpdir())).toThrow("did not end");
  });
});

describe("a mounted skills plugin", () => {
  async function entry(options: Record<string, unknown>) {
    const root = mkdtempSync(join(tmpdir(), "skill-dynamic-"));
    dirs.push(root);
    mkdirSync(join(root, "probe"));
    writeFileSync(join(root, "probe", "SKILL.md"), '---\ndescription: d\n---\nIt is !`bun -e "console.log(41+1)"`.');
    const kernel = await bootHarness({ plugins: [{ id: "dir", module: "@agent-harness/plugin-skills/Directory", options: { directory: root, ...options } }] as never });
    kernels.push(kernel);
    return kernel.root.skills.get("probe");
  }

  test("runs the commands the option allows", async () => {
    expect((await entry({ dynamicContext: { allow: ["bun -e *"] } }))?.invoke?.({})).toBe("It is 42.");
  });

  test("does not run them without the option", async () => {
    expect((await entry({}))?.invoke?.({})).toContain("[command not run, dynamic commands are off:");
  });
});
