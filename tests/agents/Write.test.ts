import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentScope, parseAgentYaml } from "@agent-harness/core";
import { AgentWriteError, AgentWriteFailure, writeAgent } from "@agent-harness/plugin-agents";

// The write helper `agents.save` will use: a file the loader accepts, a taken slug refused unless it is the file being updated.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "agents-write-"));
  dirs.push(dir);
  return dir;
};
const agent = (slug: string, description = "Does a thing"): Record<string, unknown> => ({ version: 1, agent: slug, description, instructions: "Do it." });

describe("writeAgent", () => {
  test("writes <slug>.agent.yaml that parses back to the same revision, and makes the folder", () => {
    const dir = join(folder(), "agents");
    const written = writeAgent(dir, agent("alpha"));
    expect(written).toMatchObject({ path: join(dir, "alpha.agent.yaml"), created: true });
    const parsed = parseAgentYaml(readFileSync(written.path, "utf8"));
    expect(parsed.ok && parsed.revision).toBe(written.revision);
    expect(readdirSync(dir)).toEqual(["alpha.agent.yaml"]);
  });

  test.each([
    ["the same slug in its own file", "alpha.agent.yaml"],
    ["the same slug in a file of another name", "copy.agent.yaml"],
  ])("refuses %s unless it is the file being updated", (_name, existing) => {
    const dir = folder();
    writeFileSync(join(dir, existing), readFileSync(writeAgent(folder(), agent("alpha")).path, "utf8"));
    expect(() => writeAgent(dir, agent("alpha", "Other"))).toThrow(expect.objectContaining({ failure: AgentWriteFailure.Exists }));
    const updated = writeAgent(dir, agent("alpha", "Other"), { replacing: join(dir, existing) });
    expect(readFileSync(updated.path, "utf8")).toContain("Other");
  });

  test("a changed slug writes the new file and removes the old one", () => {
    const dir = folder();
    const first = writeAgent(dir, agent("alpha"));
    writeAgent(dir, agent("beta"), { replacing: first.path });
    expect(readdirSync(dir)).toEqual(["beta.agent.yaml"]);
  });

  test.each([
    ["an unknown key", { ...agent("alpha"), colour: "red" }, AgentScope.User, "colour"],
    ["a bad slug", agent("Not A Slug"), AgentScope.User, "agent"],
    ["a server address", { ...agent("alpha"), url: "https://example.com" }, AgentScope.Project, "url"],
    ["approvals in a bundle's file", { ...agent("alpha"), approvals: { autoApprove: "read" } }, AgentScope.Bundle, "approvals"],
  ])("refuses %s, naming the key, and writes nothing", (_name, definition, scope, key) => {
    const dir = folder();
    const refusal = (() => {
      try {
        writeAgent(dir, definition, { scope });
      } catch (error) {
        return error;
      }
      return null;
    })();
    expect(refusal).toBeInstanceOf(AgentWriteError);
    expect((refusal as AgentWriteError).failure).toBe(AgentWriteFailure.Invalid);
    expect((refusal as AgentWriteError).errors.map((one) => one.path)).toContain(key);
    expect(existsSync(join(dir, "alpha.agent.yaml"))).toBe(false);
  });
});
