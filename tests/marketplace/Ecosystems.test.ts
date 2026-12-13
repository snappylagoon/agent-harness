import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { MarketplaceError, MarketplaceStore, readBundle } from "@agent-harness/plugin-marketplace";
import { cleanTemp, put, temp } from "./Support";

// The shapes real marketplaces write, found by installing the public ones (the Codex catalogue of 65 plugins, Anthropic's skills repository):
// a catalogue under `.agents/plugins`, a manifest under `.codex-plugin`, a `local` source, a policy, an entry that is the plugin itself, shared `_` documents.

afterEach(cleanTemp);

const open = (): MarketplaceStore => new MarketplaceStore({ stateDir: temp("mk-state-"), project: null });

const codexPlugin = (root: string, name: string, extra: Record<string, unknown> = {}): void => {
  put(root, `plugins/${name}/.codex-plugin/plugin.json`, JSON.stringify({ name, version: "0.1.2", description: "d", skills: "./skills/", ...extra }));
  put(root, `plugins/${name}/skills/one/SKILL.md`, "---\nname: one\ndescription: d\ncompatibility: Requires git and docker\n---\nDo one.");
};

describe("a Codex marketplace", () => {
  function codex(): string {
    const root = temp("mk-codex-");
    codexPlugin(root, "linear", { apps: "./.app.json", mcpServers: "./.mcp.json" });
    put(root, "plugins/linear/commands/_conventions.md", "shared notes, not a command");
    put(root, "plugins/linear/.mcp.json", JSON.stringify({ mcpServers: { linear: { url: "https://mcp.linear.app/mcp" } } }));
    put(root, "plugins/linear/commands/triage.md", "---\ndescription: Triage\n---\nTriage $ARGUMENTS");
    codexPlugin(root, "hidden");
    put(
      root,
      ".agents/plugins/marketplace.json",
      JSON.stringify({
        name: "openai-curated",
        interface: { displayName: "Codex official" },
        plugins: [
          { name: "linear", source: { source: "local", path: "./plugins/linear" }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" },
          { name: "hidden", source: { source: "local", path: "./plugins/hidden" }, policy: { installation: "NOT_AVAILABLE" }, category: "Productivity" },
        ],
      }),
    );
    return root;
  }

  test("is read from .agents/plugins and its local sources install", () => {
    const store = open();
    expect(store.addMarketplace(codex())).toEqual({ name: "openai-curated", plugins: 2 });
    const done = store.install("linear@openai-curated", { trusted: true });
    expect(existsSync(join(done.installPath, ".codex-plugin", "plugin.json"))).toBe(true);
    expect(done.version).toBe("0.1.2");
    expect(done.contents).toMatchObject({ skills: 1, commands: 1, apps: true, mcp: true });
  });

  test("its skills load (compatibility as text), its _ document is no command, its MCP servers are read, and apps are named, not loaded", () => {
    const store = open();
    store.addMarketplace(codex());
    const read = readBundle(store.install("linear@openai-curated", { trusted: true }).installPath);
    expect(read.skills.map((skill) => [skill.name, skill.compatibility])).toEqual([["one", "Requires git and docker"]]);
    expect(read.commands.map((command) => command.name)).toEqual(["linear:triage"]);
    const named = read.warnings.map((warning) => warning.message).join("\n");
    expect(named).toContain('"apps" is not loaded');
    expect(read.mcpServers).toEqual({ linear: { url: "https://mcp.linear.app/mcp" } });
    expect(named).not.toContain("mcpServers");
    expect(named).not.toContain("_conventions");
  });

  test("a plugin its policy does not make AVAILABLE is refused", () => {
    const store = open();
    store.addMarketplace(codex());
    let code = "";
    try {
      store.install("hidden@openai-curated", { trusted: true });
    } catch (error) {
      code = (error as MarketplaceError).code;
    }
    expect(code).toBe("invalid");
  });
});

describe("a catalogue entry that is the plugin itself (Claude Code's strict: false)", () => {
  function skillsRepository(): string {
    const root = temp("mk-skills-");
    for (const name of ["xlsx", "pdf", "other"]) {
      put(root, `skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: The ${name} skill\n---\nDo ${name}.`);
    }
    put(
      root,
      ".claude-plugin/marketplace.json",
      JSON.stringify({ name: "anthropic-agent-skills", metadata: { version: "1.0.0" }, plugins: [{ name: "document-skills", description: "Documents", source: "./", strict: false, skills: ["./skills/xlsx", "./skills/pdf"] }] }),
    );
    return root;
  }

  test("takes the skills its entry lists, and only those", () => {
    const store = open();
    store.addMarketplace(skillsRepository());
    const read = readBundle(store.install("document-skills@anthropic-agent-skills", { trusted: true }).installPath);
    expect(read.skills.map((skill) => skill.name).sort()).toEqual(["pdf", "xlsx"]);
    expect(read.manifest).toMatchObject({ name: "document-skills", description: "Documents" });
  });
});
