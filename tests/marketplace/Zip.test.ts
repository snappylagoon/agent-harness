import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { zipSync } from "fflate";

import { MarketplaceAdmin, MarketplaceError, MarketplaceKind, MarketplaceStore, ZIP_LIMITS, extractZip, importNameOf, importedBundleFolders } from "@agent-harness/plugin-marketplace";
import { readBundle } from "@agent-harness/plugin-marketplace/Bundle";
import { cleanTemp, put, temp } from "./Support";

// Importing skills from a zip, and from a folder or a zip the app uploads (docs/MARKETPLACE.md, "Skill repositories"): the zip is untrusted bytes, read with limits
// into a folder it cannot leave.

afterEach(cleanTemp);

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const zip = (files: Record<string, string>): Uint8Array => zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, enc(text)])));
const skillMd = (name: string): string => `---\ndescription: The ${name} skill\n---\nDo ${name}.`;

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

const filesUnder = (root: string, base = root): string[] =>
  readdirSync(root, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? filesUnder(join(root, entry.name), base) : [join(root, entry.name).slice(base.length + 1).replaceAll("\\", "/")]))
    .sort();

describe("extracting a zip", () => {
  test("writes the files into the folder, nested as they are", () => {
    const dest = temp("zip-out-");
    const done = extractZip(zip({ "a/SKILL.md": "x", "a/scripts/run.sh": "echo", "b.txt": "y" }), dest);
    expect(done).toMatchObject({ files: 3 });
    expect(filesUnder(dest)).toEqual(["a/SKILL.md", "a/scripts/run.sh", "b.txt"]);
    expect(readFileSync(join(dest, "a", "scripts", "run.sh"), "utf8")).toBe("echo");
  });

  test("takes off the one folder that wraps everything (a GitHub download), and only then", () => {
    const wrapped = temp("zip-out-");
    extractZip(zip({ "repo-main/skills/a/SKILL.md": "x", "repo-main/README.md": "y" }), wrapped);
    expect(filesUnder(wrapped)).toEqual(["README.md", "skills/a/SKILL.md"]);
    const two = temp("zip-out-");
    extractZip(zip({ "one/SKILL.md": "x", "two/SKILL.md": "y" }), two);
    expect(filesUnder(two)).toEqual(["one/SKILL.md", "two/SKILL.md"]);
    const mixed = temp("zip-out-");
    extractZip(zip({ "wrap/a.md": "x", "top.md": "y" }), mixed);
    expect(filesUnder(mixed)).toEqual(["top.md", "wrap/a.md"]);
  });

  test("drops the folder a Mac adds and its .DS_Store files, and reads backslashes as slashes", () => {
    const dest = temp("zip-out-");
    extractZip(zip({ "__MACOSX/._x": "junk", "s/.DS_Store": "junk", "s\\SKILL.md": "x", "t/SKILL.md": "y" }), dest);
    expect(filesUnder(dest)).toEqual(["s/SKILL.md", "t/SKILL.md"]);
  });

  test.each<[what: string, name: string]>([
    ["a path that climbs", "../evil.txt"],
    ["a path that climbs from inside", "a/../../evil.txt"],
    ["an absolute path", "/etc/evil.txt"],
    ["a drive letter", "C:/evil.txt"],
    ["a climb written with backslashes", "a\\..\\..\\evil.txt"],
  ])("refuses the whole zip for %s, and writes nothing first", (_what, name) => {
    const dest = temp("zip-out-");
    const parent = join(dest, "..");
    expect(codeOf(() => extractZip(zip({ "good/SKILL.md": "x", [name]: "evil" }), join(dest, "into")))).toBe("invalid");
    expect(existsSync(join(dest, "into"))).toBe(false);
    expect(existsSync(join(parent, "evil.txt"))).toBe(false);
  });

  test.each<[what: string, data: Uint8Array]>([
    ["bytes that are not a zip", enc("just some text, not a zip")],
    ["nothing at all", new Uint8Array()],
    ["a zip that is cut short", zip({ "a.txt": "hello hello hello" }).slice(0, 25)],
  ])("refuses %s", (_what, data) => {
    expect(codeOf(() => extractZip(data, temp("zip-out-")))).toBe("invalid");
  });

  test.each<[what: string, limits: typeof ZIP_LIMITS, files: Record<string, string>]>([
    ["more entries than allowed", { ...ZIP_LIMITS, entries: 3 }, { a: "1", b: "2", c: "3", d: "4" }],
    ["one file that unpacks too big (a zip bomb of zeros)", { ...ZIP_LIMITS, fileBytes: 1000 }, { "big.txt": "0".repeat(5000) }],
    ["a total that unpacks too big", { ...ZIP_LIMITS, totalBytes: 1500 }, { a: "0".repeat(1000), b: "0".repeat(1000) }],
    ["a zip that is too big", { ...ZIP_LIMITS, zipBytes: 50 }, { a: "x".repeat(200) }],
  ])("refuses %s, before inflating it", (_what, limits, files) => {
    const dest = temp("zip-out-");
    expect(codeOf(() => extractZip(zip(files), join(dest, "into"), limits))).toBe("invalid");
    expect(existsSync(join(dest, "into"))).toBe(false);
  });
});

function open(): { admin: MarketplaceAdmin; state: string } {
  const state = temp("mk-state-");
  return { admin: new MarketplaceAdmin(new MarketplaceStore({ stateDir: state, project: null })), state };
}

const SKILLS_ZIP = { "my-skills-main/skills/deploy/SKILL.md": skillMd("deploy"), "my-skills-main/skills/deploy/scripts/run.sh": "echo deploy", "my-skills-main/skills/notes/SKILL.md": skillMd("notes") };

describe("a zip file as a source on the engine's machine", () => {
  test("is inspected without keeping anything, refused untrusted, then imported as a bundle named after the file", () => {
    const { admin, state } = open();
    const file = join(temp("zips-"), "my-skills.zip");
    writeFileSync(file, zip(SKILLS_ZIP));
    const found = admin.inspect({ kind: MarketplaceKind.Skills, ref: file });
    expect(found).toMatchObject({ name: "my-skills", contents: { skills: 2, scripts: ["src/skills/deploy/scripts/run.sh"] } });
    expect([...found.skillNames].sort()).toEqual(["deploy", "notes"]);
    expect(importedBundleFolders(state)).toEqual([]);
    expect(codeOf(() => admin.add({ kind: MarketplaceKind.Skills, ref: file }))).toBe("needs_trust");
    expect(importedBundleFolders(state)).toEqual([]);
    const done = admin.add({ kind: MarketplaceKind.Skills, ref: file, trusted: true });
    expect(done).toMatchObject({ name: "my-skills", changed: true });
    const [folder] = importedBundleFolders(state);
    expect(readBundle(folder!).skills.map((skill) => skill.name).sort()).toEqual(["deploy", "notes"]);
  });

  test("can be updated from the same file while it is there", () => {
    const { admin, state } = open();
    const file = join(temp("zips-"), "my-skills.zip");
    writeFileSync(file, zip(SKILLS_ZIP));
    admin.add({ kind: MarketplaceKind.Skills, ref: file, trusted: true });
    writeFileSync(file, zip({ ...SKILLS_ZIP, "my-skills-main/skills/extra/SKILL.md": skillMd("extra") }));
    admin.update({ kind: MarketplaceKind.Skills, ref: "my-skills", trusted: true });
    expect(readBundle(importedBundleFolders(state)[0]!).skills.map((skill) => skill.name).sort()).toEqual(["deploy", "extra", "notes"]);
  });

  test("a zip that holds only agents/ becomes a bundle of agents, listed for the trust review", () => {
    const { admin, state } = open();
    const file = join(temp("zips-"), "team-agents.zip");
    writeFileSync(file, zip({ "team-agents/agents/rev.agent.yaml": "version: 1\nagent: rev\ndescription: Reviews\ninstructions: Review.\nskills: [team-agents:style]\n" }));
    const found = admin.inspect({ kind: MarketplaceKind.Skills, ref: file });
    expect(found.contents).toMatchObject({ name: "team-agents", skills: 0, agents: [{ name: "rev", skills: ["team-agents:style"], mcp: [] }] });
    admin.add({ kind: MarketplaceKind.Skills, ref: file, trusted: true });
    expect(readBundle(importedBundleFolders(state)[0]!).agents.map((one) => one.id)).toEqual(["team-agents:rev"]);
  });

  test.each<[what: string, make: (dir: string) => string, code: string]>([
    ["a zip with no skill in it", (dir) => (writeFileSync(join(dir, "x.zip"), zip({ "readme.md": "hi" })), join(dir, "x.zip")), "invalid"],
    ["a file that is not a zip", (dir) => (writeFileSync(join(dir, "x.txt"), "text"), join(dir, "x.txt")), "invalid"],
    ["a .zip that is not a zip inside", (dir) => (writeFileSync(join(dir, "x.zip"), "not really"), join(dir, "x.zip")), "invalid"],
    ["a zip that leaves its folder", (dir) => (writeFileSync(join(dir, "x.zip"), zip({ "../evil/SKILL.md": skillMd("evil") })), join(dir, "x.zip")), "invalid"],
  ])("refuses %s", (_what, make, code) => {
    const { admin, state } = open();
    expect(codeOf(() => admin.inspect({ kind: MarketplaceKind.Skills, ref: make(temp("zips-")) }))).toBe(code);
    expect(importedBundleFolders(state)).toEqual([]);
  });

  test("a folder is still a source, and the name of a zip comes without its extension", () => {
    expect(importNameOf("C:\\Users\\me\\Downloads\\Team Skills.zip")).toBe("team-skills");
    expect(importNameOf("/home/me/skills-v2.ZIP")).toBe("skills-v2");
    const { admin } = open();
    const folder = temp("folder-");
    put(folder, "a/SKILL.md", skillMd("a"));
    expect(admin.inspect({ kind: MarketplaceKind.Skills, ref: folder }).contents.skills).toBe(1);
  });
});

describe("an upload (a zip chosen in the app, or a folder it zipped)", () => {
  const uploads = (state: string): string => join(state, "uploads");

  test("is kept as a source, imported untrusted-refused then trusted, and the kept zip goes after the import", () => {
    const { admin, state } = open();
    const kept = admin.upload("my-skills.zip", zip(SKILLS_ZIP));
    expect(kept).toMatchObject({ name: "my-skills", bytes: zip(SKILLS_ZIP).length });
    expect(existsSync(kept.ref)).toBe(true);
    expect(importedBundleFolders(state)).toEqual([]);
    expect([...admin.inspect({ kind: MarketplaceKind.Skills, ref: kept.ref }).skillNames].sort()).toEqual(["deploy", "notes"]);
    expect(codeOf(() => admin.add({ kind: MarketplaceKind.Skills, ref: kept.ref }))).toBe("needs_trust");
    expect(existsSync(kept.ref)).toBe(true); // asked about, not yet imported: still there to be trusted
    expect(admin.add({ kind: MarketplaceKind.Skills, ref: kept.ref, trusted: true })).toMatchObject({ name: "my-skills" });
    expect(existsSync(kept.ref)).toBe(false);
    expect(readdirSync(uploads(state))).toEqual([]);
    expect(admin.list().imports.map((one) => [one.name, one.source, one.id])).toEqual([["my-skills", "uploaded my-skills.zip", "upload:my-skills.zip"]]);
  });

  test("an uploaded import has no path to update from: it says so", () => {
    const { admin } = open();
    const kept = admin.upload("kit.zip", zip(SKILLS_ZIP));
    admin.add({ kind: MarketplaceKind.Skills, ref: kept.ref, trusted: true });
    expect(codeOf(() => admin.update({ kind: MarketplaceKind.Skills, ref: "kit", trusted: true }))).toBe("invalid");
  });

  test.each<[what: string, name: string, expected: string]>([
    ["a name with a path and odd characters", "C:\\Users\\me\\My Skills (v2).zip", "my-skills-v2"],
    ["a name with no .zip", "skills", "skills"],
    ["a name that is only dots", "..", "skills"],
  ])("names the import from %s", (_what, name, expected) => {
    const { admin } = open();
    expect(admin.upload(name, zip(SKILLS_ZIP)).name).toBe(expected);
  });

  test.each<[what: string, data: Uint8Array]>([
    ["nothing", new Uint8Array()],
    ["bytes that are not a zip", enc("hello")],
  ])("refuses %s", (_what, data) => {
    const { admin, state } = open();
    expect(codeOf(() => admin.upload("x.zip", data))).toBe("invalid");
    expect(existsSync(uploads(state))).toBe(false);
  });

  test("a zip kept and never imported is removed after a day, the next time one is kept", () => {
    const { admin, state } = open();
    const old = admin.upload("old.zip", zip(SKILLS_ZIP));
    const folder = join(old.ref, "..");
    const past = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    utimesSync(folder, past, past);
    expect(statSync(folder).mtimeMs).toBeLessThan(Date.now() - 24 * 60 * 60 * 1000);
    const fresh = admin.upload("fresh.zip", zip(SKILLS_ZIP));
    expect(existsSync(old.ref)).toBe(false);
    expect(existsSync(fresh.ref)).toBe(true);
    expect(readdirSync(uploads(state))).toHaveLength(1);
  });

  test("two uploads of one name do not meet", () => {
    const { admin } = open();
    const a = admin.upload("kit.zip", zip(SKILLS_ZIP));
    const b = admin.upload("kit.zip", zip(SKILLS_ZIP));
    expect(a.ref).not.toBe(b.ref);
    expect(existsSync(a.ref) && existsSync(b.ref)).toBe(true);
  });

  test("an upload that goes through a policy that allows only GitHub is refused: it is an `upload:` source the operator must allow", () => {
    const state = temp("mk-state-");
    const admin = new MarketplaceAdmin(new MarketplaceStore({ stateDir: state, project: null, policy: { allowedSources: ["github:acme/*"] } }));
    const kept = admin.upload("kit.zip", zip(SKILLS_ZIP));
    expect(codeOf(() => admin.inspect({ kind: MarketplaceKind.Skills, ref: kept.ref }))).toBe("source_not_allowed");
    const open2 = new MarketplaceAdmin(new MarketplaceStore({ stateDir: state, project: null, policy: { allowedSources: ["upload:*"] } }));
    expect(open2.inspect({ kind: MarketplaceKind.Skills, ref: kept.ref }).contents.skills).toBe(2);
  });
});

