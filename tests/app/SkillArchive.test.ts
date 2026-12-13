import { describe, expect, test } from "bun:test";

import { unzipSync } from "fflate";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { isAgentError } from "@agent-harness/client-sdk";
import { ArchiveProblem, FOLDER_UPLOAD_LIMITS, folderNameOf, isZipName, readFolder, zipFolder } from "@agent-harness/app/features/settings/SkillArchive";
import type { FolderFile } from "@agent-harness/app/features/settings/SkillArchive";

// Skills from a zip or a folder chosen in the Skills tab: what is sent, and the demo world's answers through the real client with every answer validated.

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const file = (path: string, text = "x"): FolderFile => ({ path, data: enc(text) });
const namesIn = (zip: Uint8Array): string[] => Object.keys(unzipSync(zip)).sort();

describe("zipping a folder", () => {
  test("keeps every file at its path, the folder's own name first", () => {
    const zip = zipFolder([file("team/skills/a/SKILL.md", "---\n---\nA"), file("team/skills/a/scripts/run.sh", "echo")]);
    expect(namesIn(zip)).toEqual(["team/skills/a/SKILL.md", "team/skills/a/scripts/run.sh"]);
    expect(new TextDecoder().decode(unzipSync(zip)["team/skills/a/scripts/run.sh"]!)).toBe("echo");
  });

  test("leaves out the history, installed packages and the files a Mac adds", () => {
    const zip = zipFolder([file("t/a/SKILL.md"), file("t/.git/config"), file("t/node_modules/x/index.js"), file("t/a/node_modules/y.js"), file("t/.DS_Store")]);
    expect(namesIn(zip)).toEqual(["t/a/SKILL.md"]);
  });

  test.each<[what: string, files: FolderFile[], says: RegExp]>([
    ["no files", [], /no files to send/],
    ["only what is left out", [file("t/.git/config")], /no files to send/],
    ["too many files", Array.from({ length: FOLDER_UPLOAD_LIMITS.files + 1 }, (_, i) => file(`t/f${i}.md`, "")), /at most 5000/],
    ["too many bytes", [{ path: "t/big.md", data: new Uint8Array(FOLDER_UPLOAD_LIMITS.bytes + 1) }], /at most 50 MB/],
  ])("refuses %s, in words", (_what, files, says) => {
    let raised: unknown;
    try {
      zipFolder(files);
    } catch (error) {
      raised = error;
    }
    expect(raised).toBeInstanceOf(ArchiveProblem);
    expect((raised as Error).message).toMatch(says);
  });

  test.each<[paths: string[], name: string]>([
    [["team-skills/a/SKILL.md", "team-skills/b.md"], "team-skills"],
    [["SKILL.md"], "SKILL.md"],
    [[], "skills"],
    [[""], "skills"],
  ])("%j is named %s", (paths, name) => {
    expect(folderNameOf(paths)).toBe(name);
  });

  test.each<[name: string, zip: boolean]>([
    ["kit.zip", true],
    ["KIT.ZIP", true],
    ["kit.zip.txt", false],
    ["kit", false],
  ])("%s is a zip name: %s", (name, zip) => {
    expect(isZipName(name)).toBe(zip);
  });

  test("reads a chosen folder's files at the paths the browser gives, or their own names when it gives none", async () => {
    const inside = new File(["# a"], "SKILL.md");
    Object.defineProperty(inside, "webkitRelativePath", { value: "team\\a\\SKILL.md" });
    const plain = new File(["text"], "notes.md");
    const read = await readFolder([inside, plain]);
    expect(read.map((one) => one.path)).toEqual(["team/a/SKILL.md", "notes.md"]);
    expect(new TextDecoder().decode(read[0]!.data)).toBe("# a");
  });
});

describe("the demo world's skill imports from a zip, through the client with every answer validated", () => {
  const client = (options: { operator?: boolean } = {}) => createDemoBackend({ validate: true, ...options }).client;
  const code = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
      return "none";
    } catch (error) {
      return isAgentError(error) ? error.code : String(error);
    }
  };
  const zip = zipFolder([file("kit/skills/deploy/SKILL.md"), file("kit/skills/deploy/scripts/run.sh", "echo"), file("kit/skills/notes/SKILL.md")]);

  test("is kept, inspected, refused until trusted, imported, and its skills are in use", async () => {
    const demo = client();
    const kept = await demo.marketplace.upload({ name: "kit.zip" }, zip, { contentType: "application/zip" });
    expect(kept).toMatchObject({ name: "kit", bytes: zip.length });
    const found = await demo.marketplace.inspect({ kind: "skills", ref: kept.ref });
    expect([...found.skillNames].sort()).toEqual(["deploy", "notes"]);
    expect(found.contents).toMatchObject({ skills: 2, scripts: ["src/skills/deploy/scripts/run.sh"] });
    expect(await code(demo.marketplace.add({ kind: "skills", ref: kept.ref, trusted: false }))).toBe("marketplace_needs_trust");
    expect(await demo.marketplace.add({ kind: "skills", ref: kept.ref, trusted: true })).toMatchObject({ name: "kit", changed: true });
    expect((await demo.marketplace.list({})).imports.map((one) => [one.name, one.source, one.skills])).toEqual([["kit", "uploaded kit.zip", 2]]);
    expect((await demo.skills.list({})).items.map((skill) => skill.name)).toEqual(expect.arrayContaining(["kit:deploy", "kit:notes"]));
  });

  test("an uploaded import has no source to update from, and removes like any other", async () => {
    const demo = client();
    const kept = await demo.marketplace.upload({ name: "kit.zip" }, zip, { contentType: "application/zip" });
    await demo.marketplace.add({ kind: "skills", ref: kept.ref, trusted: true });
    expect(await code(demo.marketplace.update({ kind: "skills", ref: "kit", trusted: true }))).toBe("marketplace_invalid");
    await demo.marketplace.remove({ kind: "skills", ref: "kit" });
    expect((await demo.marketplace.list({})).imports).toEqual([]);
  });

  test.each<[what: string, bytes: Uint8Array, at: "upload" | "inspect"]>([
    ["bytes that are not a zip", enc("hello there"), "upload"],
    ["a zip with no skill in it", zipFolder([file("kit/readme.md")]), "inspect"],
  ])("refuses %s", async (_what, bytes, at) => {
    const demo = client();
    if (at === "upload") {
      expect(await code(demo.marketplace.upload({ name: "x.zip" }, bytes, { contentType: "application/zip" }))).toBe("marketplace_invalid");
      return;
    }
    const kept = await demo.marketplace.upload({ name: "x.zip" }, bytes, { contentType: "application/zip" });
    expect(await code(demo.marketplace.inspect({ kind: "skills", ref: kept.ref }))).toBe("marketplace_invalid");
  });

  test("a plain token may not upload", async () => {
    expect(await code(client({ operator: false }).marketplace.upload({ name: "kit.zip" }, zip, { contentType: "application/zip" }))).toBe("token_scope_forbidden");
  });
});
