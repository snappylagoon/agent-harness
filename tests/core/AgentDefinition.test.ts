import { describe, expect, test } from "bun:test";

import {
  AgentScope,
  agentRevision,
  agentToYaml,
  agentWidenings,
  parseAgentYaml,
  type AgentDefinition,
  type AgentParseResult,
} from "@agent-harness/core";

const MINIMAL = `
version: 1
agent: code-reviewer
description: Reviews a diff
instructions: Report each problem with file and line.
`;

const parsed = (text: string, scope?: AgentScope): Extract<AgentParseResult, { ok: true }> => {
  const result = parseAgentYaml(text, scope);
  if (!result.ok) {
    throw new Error(JSON.stringify(result.errors));
  }
  return result;
};
const errorsOf = (text: string, scope?: AgentScope): { path: string; message: string }[] => {
  const result = parseAgentYaml(text, scope);
  return result.ok ? [] : [...result.errors];
};

describe("a valid file", () => {
  test("the minimal one parses and has a 12 character revision", () => {
    const result = parsed(MINIMAL);
    expect(result.definition.agent).toBe("code-reviewer");
    expect(result.revision).toMatch(/^[0-9a-f]{12}$/);
  });

  test("delegates, deny_commands and shell_profile are accepted and kept, delegates sorted", () => {
    const { definition } = parsed(`${MINIMAL}delegates: [writer, explorer]\ndeny_commands: ["git push*"]\nshell_profile: read_only\n`);
    expect([definition.delegates, definition.deny_commands, definition.shell_profile]).toEqual([["explorer", "writer"], ["git push*"], "read_only"]);
  });

  test("browser_profile is trimmed and kept", () => {
    expect(parsed(`${MINIMAL}browser_profile: "  Work sites  "\n`).definition.browser_profile).toBe("Work sites");
  });

  test("instructionsFile alone is valid", () => {
    expect(parsed("version: 1\nagent: a\ndescription: d\ninstructionsFile: ./a.md\n").definition.instructionsFile).toBe("./a.md");
  });
});

describe("an invalid file names the path", () => {
  test.each([
    ["an unknown key", `${MINIMAL}colour: red\n`, "colour"],
    ["an unknown key in a group", `${MINIMAL}limits: { maxStep: 3 }\n`, "limits.maxStep"],
    ["a wrong version", MINIMAL.replace("version: 1", "version: 2"), "version"],
    ["a bad slug", MINIMAL.replace("code-reviewer", "Code Reviewer"), "agent"],
    ["no instructions", "version: 1\nagent: a\ndescription: d\n", "instructions"],
    ["both instructions", `${MINIMAL}instructionsFile: ./a.md\n`, "instructions"],
    ["a bad entry", `${MINIMAL}mcp: [ok, "bad name"]\n`, "mcp[1]"],
    ["a delegate that is not a slug", `${MINIMAL}delegates: [Reviewer]\n`, "delegates[0]"],
    ["a delegate named twice", `${MINIMAL}delegates: [a, a]\n`, "delegates"],
    ["an empty command rule", `${MINIMAL}deny_commands: [""]\n`, "deny_commands[0]"],
    ["a multi-line command rule", `${MINIMAL}deny_commands: ["rm\\nls"]\n`, "deny_commands[0]"],
    ["an empty browser profile", `${MINIMAL}browser_profile: "  "\n`, "browser_profile"],
    ["a browser profile over 80 characters", `${MINIMAL}browser_profile: ${"x".repeat(81)}\n`, "browser_profile"],
    ["a shell profile that writes", `${MINIMAL}shell_profile: write\n`, "shell_profile"],
    ["a null limit (no limit would widen)", `${MINIMAL}limits: { maxSteps: null }\n`, "limits.maxSteps"],
  ])("%s", (_name, text, path) => {
    expect(errorsOf(text).map((error) => error.path)).toContain(path);
  });

  test("text that is not YAML is one error with an empty path", () => {
    expect(errorsOf("a: [")).toHaveLength(1);
    expect(errorsOf("a: [")[0]!.path).toBe("");
  });
});

describe("a refused file", () => {
  test.each([
    ["a stdio command", `${MINIMAL}mcp:\n  - { name: x, command: node }\n`, "mcp[0].command"],
    ["command args", `${MINIMAL}mcp:\n  - { name: x, args: [a] }\n`, "mcp[0].args"],
    ["env", `${MINIMAL}env: { A: b }\n`, "env"],
    ["a working directory", `${MINIMAL}cwd: /tmp\n`, "cwd"],
    ["a secret value", `${MINIMAL}instructions: x\n`.replace("instructions: x", "instructions: use sk-abcdefghijklmnopqrstu"), "instructions"],
    ["a secret in an inline skill", `${MINIMAL}skills:\n  - { name: s, description: d, body: "ghp_abcdefghijklmnopqrstuvwxyz" }\n`, "skills[0].body"],
    ["a secret key", `${MINIMAL}token: abc\n`, "token"],
    ["a folder key", `${MINIMAL}folders: [a]\n`, "folders"],
    ["a folder path in a name", `${MINIMAL}mcp: [/etc/x]\n`, "mcp[0]"],
    ["a Windows folder path in a model", `${MINIMAL}model: "C:\\\\x"\n`, "model"],
    ["an instructionsFile that leaves the bundle", "version: 1\nagent: a\ndescription: d\ninstructionsFile: ../x.md\n", "instructionsFile"],
    ["full tool access", `${MINIMAL}tools: { access: full }\n`, "tools.access"],
    ["full approval", `${MINIMAL}approvals: { autoApprove: full }\n`, "approvals.autoApprove"],
  ])("%s", (_name, text, path) => {
    expect(errorsOf(text).map((error) => error.path)).toContain(path);
  });

  test.each([
    [AgentScope.Bundle, true],
    [AgentScope.User, false],
  ])("approvals from the %s scope: refused is %p", (scope, refused) => {
    const paths = errorsOf(`${MINIMAL}approvals: { autoApprove: read }\n`, scope).map((error) => error.path);
    expect(paths.includes("approvals")).toBe(refused);
  });
});

describe("the revision", () => {
  const RICH = `${MINIMAL}mcp: [github, docs]\ntools: { enabled: [grep, file_read] }\nlimits: { maxSteps: 5, maxSeconds: 60 }\n`;

  test.each([
    ["key order", "limits: { maxSeconds: 60, maxSteps: 5 }\ntools: { enabled: [grep, file_read] }\nmcp: [github, docs]\ninstructions: Report each problem with file and line.\ndescription: Reviews a diff\nagent: code-reviewer\nversion: 1\n"],
    ["comments and spacing", `# a comment\n${RICH.replace("version: 1", "version:   1   # one")}\n\n`],
    ["set order and repeats", RICH.replace("[github, docs]", "[docs, github, docs]").replace("[grep, file_read]", "[file_read, grep]")],
    ["line ends and outer space", RICH.replace("Reviews a diff", '"  Reviews a diff  "')],
  ])("is stable under %s", (_name, text) => {
    expect(parsed(text).revision).toBe(parsed(RICH).revision);
  });

  test.each([
    ["the instructions", RICH.replace("each problem", "every problem")],
    ["a limit", RICH.replace("maxSteps: 5", "maxSteps: 6")],
    ["a server", RICH.replace("[github, docs]", "[github]")],
    ["a browser profile", `${RICH}browser_profile: Work\n`],
  ])("changes with %s", (_name, text) => {
    expect(parsed(text).revision).not.toBe(parsed(RICH).revision);
  });
});

describe("round trip", () => {
  const FULL = `${MINIMAL}model: bedrock-eu:sonnet
reasoning: high
skills:
  - review-checklist
  - { name: "bundle:style", hash: 0123456789ab }
  - name: house-rules
    description: Our rules
    body: |
      Line one.
      Line two.
    files: { "a.txt": "text" }
mcp: [github]
tools: { enabled: [grep], access: write }
limits: { maxSteps: 12, maxCostUsd: 0.5 }
approvals: { autoApprove: read }
`;

  test.each([["the minimal file", MINIMAL], ["a file with every key", FULL]])("%s keeps its meaning", (_name, text) => {
    const first = parsed(text);
    const again = parsed(agentToYaml(first.definition));
    expect(again.definition).toEqual(first.definition);
    expect(again.revision).toBe(first.revision);
  });
});

describe("requires", () => {
  test("is computed from the file: skills by reference, servers and tools; inline skills are not required", () => {
    const result = parsed(`${MINIMAL}skills:
  - zeta
  - { name: "bundle:style", hash: 0123456789ab }
  - { name: inline, description: d, body: b }
mcp: [github, docs]
tools: { enabled: [grep, github___get_pull_request] }
`);
    expect(result.requires).toEqual({
      skills: [{ name: "bundle:style", hash: "0123456789ab" }, { name: "zeta" }],
      mcp: ["docs", "github"],
      tools: ["github___get_pull_request", "grep"],
    });
  });

  test("a minimal file requires nothing", () => {
    expect(parsed(MINIMAL).requires).toEqual({ skills: [], mcp: [], tools: [] });
  });
});

describe("skills union", () => {
  test.each([
    ["a name", "skills: [plain]", { name: "plain" }],
    ["a bundle name", "skills: [bundle:plain]", { name: "bundle:plain" }],
    ["a pinned reference", "skills: [{ name: plain, hash: 0123456789ab }]", { name: "plain", hash: "0123456789ab" }],
    ["an inline skill", "skills: [{ name: plain, description: d, body: b }]", { name: "plain", description: "d", body: "b" }],
  ])("%s", (_name, line, expected) => {
    expect(parsed(`${MINIMAL}${line}\n`).definition.skills).toEqual([expected]);
  });

  test.each([
    ["an extra key", "skills: [{ name: plain, extra: 1 }]", "skills[0].extra"],
    ["a bad hash", "skills: [{ name: plain, hash: zz }]", "skills[0].hash"],
    ["an oversize inline file", `skills: [{ name: s, description: d, body: b, files: { f: "${"x".repeat(256 * 1024 + 1)}" } }]`, "skills[0].files.f"],
  ])("refuses %s", (_name, line, path) => {
    expect(errorsOf(`${MINIMAL}${line}\n`).map((error) => error.path)).toContain(path);
  });
});

describe("narrowing", () => {
  const base = parsed(MINIMAL).definition;
  const asking = (patch: Partial<AgentDefinition>): AgentDefinition => ({ ...base, ...patch });

  test.each([
    ["a lower limit", { maxSteps: 5 }, { limits: { maxSteps: 3 } }, []],
    ["a higher limit", { maxSteps: 5 }, { limits: { maxSteps: 9 } }, ["limits.maxSteps"]],
    ["a limit the type left unbounded", {}, { limits: { maxSteps: 9 } }, []],
  ])("%s", (_name, held, patch, expected) => {
    expect(agentWidenings({ limits: held }, asking(patch))).toEqual(expected);
  });

  test.each([
    ["write over a read ceiling", { approvals: { autoApprove: "read" } }, { approvals: { autoApprove: "write" } }, ["approvals.autoApprove"]],
    ["read under a write ceiling", { approvals: { autoApprove: "write" } }, { approvals: { autoApprove: "read" } }, []],
    ["no ceiling reads as the strictest", {}, { approvals: { autoApprove: "write" } }, ["approvals.autoApprove"]],
    ["a tool the type does not enable", { tools: { enabled: ["grep"] } }, { tools: { enabled: ["grep", "rm"] } }, ["tools.enabled"]],
    ["a subset of the tools", { tools: { enabled: ["grep", "rm"] } }, { tools: { enabled: ["grep"] } }, []],
    ["a wider tool access", { tools: { access: "read" } }, { tools: { access: "delete" } }, ["tools.access"]],
  ] as const)("%s", (_name, ceiling, patch, expected) => {
    expect(agentWidenings(ceiling as never, asking(patch as never))).toEqual([...expected]);
  });

  test("the revision of a narrowed copy differs", () => {
    expect(agentRevision(asking({ limits: { maxSteps: 1 } }))).not.toBe(agentRevision(base));
  });
});

describe("assignable agents", () => {
  const base = "version: 1\nagent: lead\ndescription: d\ninstructions: i\n";

  test.each(["delegates", "assignableAgents"])("%s preserves the legacy revision pin and public YAML", (key) => {
    const first = parsed(`${base}${key}: [reviewer, builder]\n`);
    expect(first.definition.assignableAgents).toEqual(["builder", "reviewer"]);
    expect(first.definition.delegates).toEqual(first.definition.assignableAgents);
    expect(first.revision).toBe("239b6f6031cb");
    const yaml = agentToYaml(first.definition);
    expect(yaml).not.toContain("assignableAgents:");
    expect(parsed(yaml)).toEqual(first);
  });

  test("equivalent old and new lists may coexist", () => {
    expect(parsed(`${base}assignableAgents: [builder, reviewer]\ndelegates: [reviewer, builder]\n`).revision).toBe("239b6f6031cb");
  });

  test.each([
    ["assignableAgents: [Builder]", "assignableAgents[0]"],
    ["assignableAgents: [builder, builder]", "assignableAgents"],
    ["assignableAgents: [builder]\ndelegates: [reviewer]", "assignableAgents"],
    ["assignableAgents: []\ndelegates: [reviewer]", "assignableAgents"],
  ])("rejects %s", (extra, path) => {
    expect(errorsOf(`${base}${extra}\n`).map((error) => error.path)).toContain(path);
  });
});
