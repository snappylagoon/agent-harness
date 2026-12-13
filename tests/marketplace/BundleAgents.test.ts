import { afterEach, describe, expect, test } from "bun:test";

import { bundleContents, readBundle } from "@agent-harness/plugin-marketplace";
import { bundle, cleanTemp, temp } from "./Support";

// A bundle's agents (docs/MARKETPLACE.md, docs/AGENTS.md): `agents/*.agent.yaml` and the files the manifest lists load under the `bundle` scope.

afterEach(cleanTemp);

const agent = (name: string, extra = ""): string => `version: 1\nagent: ${name}\ndescription: The ${name} agent\ninstructions: Do the ${name} work.\n${extra}`;

describe("the agents of a bundle", () => {
  test.each<[what: string, spec: Parameters<typeof bundle>[1], ids: string[]]>([
    ["the default folder", { name: "demo", files: { "agents/a.agent.yaml": agent("a"), "agents/b.agent.yaml": agent("b") } }, ["demo:a", "demo:b"]],
    ["a folder and a file the manifest lists", { name: "demo", manifest: { agents: ["team", "solo.agent.yaml"] }, files: { "team/a.agent.yaml": agent("a"), "solo.agent.yaml": agent("c"), "agents/ignored.agent.yaml": agent("x") } }, ["demo:a", "demo:c"]],
  ])("load from %s as bundle:slug, with no warning", (_what, spec, ids) => {
    const read = readBundle(bundle(temp(), spec));
    expect(read.agents.map((one) => one.id)).toEqual(ids);
    expect(read.warnings).toEqual([]);
  });

  test.each<[what: string, extra: string, key: string]>([
    ["approvals", "approvals: { autoApprove: read }\n", "approvals"],
    ["a command", "command: sh\n", "command"],
    ["a folder path", "folders: [/etc]\n", "folders"],
    ["a widening tool access", "tools: { access: full }\n", "tools.access"],
  ])("a bundle agent with %s is not loaded, and the warning names %s", (_what, extra, key) => {
    const read = readBundle(bundle(temp(), { name: "demo", files: { "agents/bad.agent.yaml": agent("bad", extra), "agents/good.agent.yaml": agent("good") } }));
    expect(read.agents.map((one) => one.id)).toEqual(["demo:good"]);
    expect(read.warnings.map((warning) => warning.message).join("\n")).toMatch(new RegExp(`bad.agent.yaml: agent not loaded: .*${key}`));
  });

  test("the trust review lists each agent with its skills and servers", () => {
    const root = bundle(temp(), { name: "demo", skills: { style: "x" }, files: { "agents/rev.agent.yaml": agent("rev", "skills: [demo:style, { name: inline, description: d, body: b }]\nmcp: [github]\n") } });
    expect(bundleContents(root).agents).toEqual([{ name: "rev", description: "The rev agent", skills: ["demo:style", "inline"], mcp: ["github"], instructions: "Do the rev work." }]);
  });
});
