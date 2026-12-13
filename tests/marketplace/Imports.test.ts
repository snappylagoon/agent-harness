import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { MarketplaceAdmin, MarketplaceError, MarketplaceKind, MarketplaceStore, importNameOf, importedBundleFolders } from "@agent-harness/plugin-marketplace";
import { readBundle } from "@agent-harness/plugin-marketplace/Bundle";
import { bundle, catalogue, cleanTemp, commitAll, fileUrl, put, temp } from "./Support";

// Skill repositories and the admin facade the app's Skills tab drives (docs/MARKETPLACE.md, "Skill repositories" and "The app").

afterEach(cleanTemp);

const skill = (root: string, path: string, body = "Do it."): void => put(root, `${path}/SKILL.md`, `---\ndescription: ${path}\n---\n${body}`);

function open(): { admin: MarketplaceAdmin; state: string; changes: () => number } {
  const state = temp("mk-state-");
  let changes = 0;
  const store = new MarketplaceStore({ stateDir: state, project: temp("mk-project-"), onChange: () => void (changes += 1) });
  return { admin: new MarketplaceAdmin(store), state, changes: () => changes };
}

const codeOf = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    if (error instanceof MarketplaceError) {
      return error.code;
    }
    throw error;
  }
  return "none";
};

/** A git repository of skills, nested by category as Hermes publishes them, with one script. */
function skillRepo(): string {
  const root = temp("mk-skills-");
  skill(root, "skills/devops/deploy");
  skill(root, "skills/devops/rollback");
  skill(root, "skills/writing/summarize");
  put(root, "skills/devops/deploy/scripts/run.sh", "echo deploy");
  commitAll(root);
  return root;
}

describe("a skill repository", () => {
  test.each([
    ["owner/hermes-agent", "hermes-agent"],
    ["https://github.com/Almured/HermesHub.git", "hermeshub"],
    ["git@github.com:acme/My_Skills.git", "my-skills"],
  ])("%s is imported as the bundle %s", (source, name) => {
    expect(importNameOf(source)).toBe(name);
  });

  test("is refused untrusted, with what it ships, and imports nothing", () => {
    const { admin, state } = open();
    const repo = skillRepo();
    try {
      admin.add({ kind: MarketplaceKind.Skills, ref: fileUrl(repo) });
      throw new Error("expected needs_trust");
    } catch (error) {
      expect(error).toBeInstanceOf(MarketplaceError);
      const refused = error as MarketplaceError;
      expect(refused.code).toBe("needs_trust");
      expect((refused.details["contents"] as { skills: number; scripts: string[] }).skills).toBe(3);
      expect((refused.details["contents"] as { scripts: string[] }).scripts.some((file) => file.endsWith("run.sh"))).toBe(true);
    }
    expect(importedBundleFolders(state)).toEqual([]);
  });

  test("once trusted loads every nested skill as name:skill, and is listed", () => {
    const { admin, state, changes } = open();
    const done = admin.add({ kind: MarketplaceKind.Skills, ref: fileUrl(skillRepo()), trusted: true });
    expect(done).toMatchObject({ kind: "skills", name: expect.stringMatching(/^mk-skills-/), changed: true });
    expect(changes()).toBe(1);
    const [folder] = importedBundleFolders(state);
    expect(readBundle(folder!).skills.map((one) => one.name).sort()).toEqual(["deploy", "rollback", "summarize"]);
    expect(admin.list().imports).toMatchObject([{ name: done.name, skills: 3 }]);
  });

  test("a repository that is one SKILL.md at its root imports as one skill", () => {
    const { admin, state } = open();
    const root = temp("mk-one-");
    skill(root, ".");
    commitAll(root);
    admin.add({ kind: MarketplaceKind.Skills, ref: fileUrl(root), trusted: true });
    expect(readBundle(importedBundleFolders(state)[0]!).skills).toHaveLength(1);
  });

  test.each([
    ["has no skill in it", () => { const root = temp("mk-empty-"); put(root, "README.md", "hi"); return commitAll(root) && root; }, "invalid"],
    ["is already imported", () => skillRepo(), "already"],
  ])("a repository that %s is refused as %s", (_name, make, code) => {
    const { admin } = open();
    const repo = make();
    if (code === "already") {
      admin.add({ kind: MarketplaceKind.Skills, ref: fileUrl(repo), trusted: true });
    }
    expect(codeOf(() => admin.add({ kind: MarketplaceKind.Skills, ref: fileUrl(repo), trusted: true }))).toBe(code);
  });

  test("is updated to the new commit and removed", () => {
    const { admin, state } = open();
    const repo = skillRepo();
    const { name } = admin.add({ kind: MarketplaceKind.Skills, ref: fileUrl(repo), trusted: true });
    expect(admin.update({ kind: MarketplaceKind.Skills, ref: name, trusted: true }).changed).toBe(false);
    skill(repo, "skills/writing/proofread");
    commitAll(repo, "more");
    expect(admin.update({ kind: MarketplaceKind.Skills, ref: name, trusted: true })).toMatchObject({ changed: true, message: expect.stringContaining("4 skill") });
    admin.remove({ kind: MarketplaceKind.Skills, ref: name });
    expect(existsSync(join(state, "imports", name))).toBe(false);
    expect(codeOf(() => admin.remove({ kind: MarketplaceKind.Skills, ref: name }))).toBe("not_found");
  });
});

describe("the admin facade", () => {
  test("adds a marketplace, installs a plugin, lists both, and turns it off and uninstalls it", () => {
    const { admin } = open();
    const root = temp("mk-market-");
    bundle(join(root, "plugins", "tools"), { name: "tools", version: "1.0.0", skills: { lint: "Lint it." } });
    catalogue(root, "team", [{ name: "tools", source: "./plugins/tools" }]);
    admin.add({ kind: MarketplaceKind.Marketplace, ref: root });
    expect(codeOf(() => admin.add({ kind: MarketplaceKind.Plugin, ref: "tools@team" }))).toBe("needs_trust");
    admin.add({ kind: MarketplaceKind.Plugin, ref: "tools@team", trusted: true });
    expect(admin.list()).toMatchObject({ plugins: [{ plugin: "tools", installed: ["user"] }], installed: [{ spec: "tools@team", enabled: true }], scopes: ["user", "project", "local"] });
    admin.setEnabled({ ref: "tools@team", enabled: false });
    expect(admin.list().installed[0]!.enabled).toBe(false);
    admin.remove({ kind: MarketplaceKind.Plugin, ref: "tools@team" });
    expect(admin.list().installed).toEqual([]);
  });

  test("inspects a plugin without installing it, and refuses to inspect a marketplace", () => {
    const { admin } = open();
    const root = temp("mk-market-");
    bundle(join(root, "plugins", "tools"), { name: "tools", version: "1.0.0", skills: { lint: "Lint it." } });
    catalogue(root, "team", [{ name: "tools", source: "./plugins/tools" }]);
    admin.add({ kind: MarketplaceKind.Marketplace, ref: root });
    expect(admin.inspect({ kind: MarketplaceKind.Plugin, ref: "tools@team" })).toMatchObject({ version: "1.0.0", contents: { skills: 1 } });
    expect(admin.list().installed).toEqual([]);
    expect(codeOf(() => admin.inspect({ kind: MarketplaceKind.Marketplace, ref: root }))).toBe("invalid");
  });

  test("a scope that needs a project is refused when the host has none", () => {
    const state = temp("mk-state-");
    const admin = new MarketplaceAdmin(new MarketplaceStore({ stateDir: state }));
    expect(admin.list().scopes).toEqual(["user"]);
    expect(codeOf(() => admin.setEnabled({ ref: "a@b", enabled: true, scope: "project" }))).toBe("invalid");
  });
});
