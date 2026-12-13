import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { COMMANDS, UsageError, VERSION, completionScript, findCommand, main, parseArgs } from "@agent-harness/cli";
import type { Command, FlagSpec, Io } from "@agent-harness/cli";

import { cli } from "./Support";

const SPECS: readonly FlagSpec[] = [
  { name: "json", kind: "boolean", description: "" },
  { name: "limit", kind: "number", description: "" },
  { name: "title", kind: "string", short: "t", description: "" },
  { name: "tag", kind: "list", description: "" },
];

describe("the argument parser", () => {
  test.each([
    [["a", "b"], ["a", "b"], {}],
    [["--json", "x"], ["x"], { json: true }],
    [["--limit", "5", "x"], ["x"], { limit: 5 }],
    [["--limit=5"], [], { limit: 5 }],
    [["--limit", "-5"], [], { limit: -5 }],
    [["-t", "hello world"], [], { title: "hello world" }],
    [["--title=a=b"], [], { title: "a=b" }],
    [["--tag", "a", "--tag", "b"], [], { tag: ["a", "b"] }],
    [["--", "--json", "x"], ["--json", "x"], {}],
    [["--json=false"], [], { json: false }],
    [["-5"], ["-5"], {}],
  ] as const)("%j", (argv, positionals, flags) => {
    const parsed = parseArgs(argv, SPECS);
    expect(parsed.positionals).toEqual([...positionals]);
    expect(parsed.flags.toObject()).toEqual(flags as never);
  });

  test.each([
    [["--nope"], "unknown flag --nope"],
    [["-x"], "unknown flag -x"],
    [["--limit"], "--limit needs a value"],
    [["--limit", "many"], "needs a number"],
    [["--json=maybe"], "takes no value"],
  ] as const)("%j is a usage error", (argv, message) => {
    expect(() => parseArgs(argv, SPECS)).toThrow(UsageError);
    expect(() => parseArgs(argv, SPECS)).toThrow(message);
  });
});

describe("the command table", () => {
  test.each([
    [["run", "hello"], "run"],
    [["--json", "sessions", "ls"], "sessions ls"],
    [["--url", "http://x", "sessions", "show", "ses_1"], "sessions show"],
    [["memory", "tombstones", "lift", "t1"], "memory tombstones lift"],
    [["config", "keys"], "config keys"],
    [["config"], "config"],
    [["serve", "--port", "1"], "serve"],
  ] as const)("%j finds %s", (argv, name) => {
    expect(findCommand(argv, new Set(["--url"]))?.path.join(" ")).toBe(name);
  });

  test("a path is unique and every command has a summary", () => {
    const paths = COMMANDS.map((c) => c.path.join(" "));
    expect(new Set(paths).size).toBe(paths.length);
    expect(COMMANDS.filter((c) => c.summary === "")).toEqual([]);
  });

  test.each(COMMANDS.filter((c) => c.raw !== true).map((c) => [c.path.join(" "), c] as const))("--help of %s is made from its row", async (name, command) => {
    const { out, code } = await cli([...command.path, "--help"]);
    expect(code).toBe(0);
    expect(out).toContain(`agha ${name}`);
    expect(out).toContain(command.summary);
    for (const spec of command.flags) {
      expect(out).toContain(`--${spec.name}`);
    }
  });

  test("serve hands its flags (and --help) to the API program", async () => {
    const { out, code } = await cli(["serve", "--help"]);
    expect(code).toBe(0);
    expect(out).toContain("--exit-on-stdin-close");
    expect((await cli(["help", "serve"])).out).toContain("agha serve");
  });

  test("an unknown command is a usage error with a hint", async () => {
    const { code, err } = await cli(["sesions", "ls"]);
    expect(code).toBe(2);
    expect(err).toContain("unknown command sesions");
  });

  test.each([
    [["sessions", "show"], "needs <session-id>"],
    [["sessions", "ls", "extra"], "takes no arguments"],
  ] as const)("%j: wrong arguments", async (argv, message) => {
    const { code, err } = await cli(argv);
    expect(code).toBe(2);
    expect(err).toContain(message);
  });
});

describe("completion scripts", () => {
  test.each(["bash", "zsh", "pwsh"])("%s lists every command word and flag", (shell) => {
    const script = completionScript(shell, COMMANDS);
    for (const word of new Set(COMMANDS.map((c) => c.path[0]!))) {
      expect(script).toContain(word);
    }
    expect(script).toContain("--transcript");
    expect(script).toContain(shell === "pwsh" ? "Register-ArgumentCompleter" : `complete -F _agha_complete agha ${HARNESS_NAME}`);
  });

  test("`agha completion` prints it and refuses an unknown shell", async () => {
    expect((await cli(["completion", "bash"])).out).toContain("_agha_complete");
    expect((await cli(["completion", "tcsh"])).code).toBe(2);
  });
});

describe("global flags of the program", () => {
  test.each([[["--version"]], [["-V"]], [["sessions", "--version"]], [["whatever", "-V"]]])("%j prints the version", async (argv) => {
    const { code, out } = await cli(argv);
    expect([code, out]).toEqual([0, `${VERSION}\n`]);
  });

  test("--quiet hides notes but not errors; --no-input refuses a prompt with exit 2", async () => {
    const noisy: Command = { path: ["noisy"], summary: "", usage: "", min: 0, max: 0, flags: [], client: false, async run(ctx) { ctx.note("progress"); } };
    const ask: Command = { path: ["ask"], summary: "", usage: "", min: 0, max: 0, flags: [], client: false, async run(ctx) { await ctx.io.readLine("sure? "); } };
    const run = async (argv: string[]) => {
      let err = "";
      const io: Io = { stdout: () => undefined, stderr: (t) => void (err += t), readLine: async () => "y", readAll: async () => null, env: {}, platform: "linux", interactive: true };
      return { code: await main(argv, io, [noisy, ask]), err };
    };
    expect((await run(["noisy"])).err).toBe("progress\n");
    expect((await run(["noisy", "-q"])).err).toBe("");
    expect((await run(["ask"])).code).toBe(0);
    const refused = await run(["ask", "--no-input", "--quiet"]);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("--no-input");
  });
});
