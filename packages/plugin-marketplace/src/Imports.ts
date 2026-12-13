import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { newId } from "@agent-harness/core";
import { AGENT_FILE_SUFFIX } from "@agent-harness/plugin-agents";
import { BUNDLE_MANIFESTS, BUNDLE_NAME, bundleContents, manifestOf } from "./Bundle";
import type { IBundleContents } from "./Bundle";
import { CATALOGUE_FILES, MarketplaceError, MarketplaceErrorCode, safeKey, writeJson } from "./Store";
import type { MarketplaceStore } from "./Store";
import { ZIP_LIMITS, extractZip, looksLikeZip } from "./Zip";

/**
 * Skill repositories (docs/MARKETPLACE.md, "Skill repositories"): a git repository that is only a tree of `SKILL.md` folders, as Hermes and OpenClaw publish
 * theirs, is not a marketplace and has nothing to install. Importing one clones it and wraps it as a bundle, so it loads like any other:
 *
 *   <stateDir>/imports/<name>/.claude-plugin/plugin.json   written here: { name, version, description, skills: [the folders that hold skill folders] }
 *   <stateDir>/imports/<name>/.import.json                 { source, id, commit, addedAt }
 *   <stateDir>/imports/<name>/src/                         the clone (a repository that has its own plugin manifest is left as it is, in `src/`)
 *
 * `bundles-directory` reads `<stateDir>/imports` beside what the marketplace installed. The same trust rules apply: nothing is imported untrusted
 * (`needs_trust` says what the repository ships), the deployment's policy decides which sources are allowed, and a pin is not offered (an import is `main` as cloned).
 */

/**
 * Move a folder into place. On Windows a rename over a path that was just removed can fail with EPERM or EBUSY for a moment, because the indexer,
 * an antivirus scan or a late handle still holds the old folder: retry a few times with a short pause before giving up.
 */
function moveDir(from: string, to: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") || attempt >= 10) {
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
    }
  }
}

/** The folder under the state folder that holds the imports. */
export const IMPORTS_FOLDER = "imports";

/** Where an uploaded zip waits between the upload and the import: `<stateDir>/uploads/<id>/<name>.zip`. A file left there is removed after a day. */
export const UPLOADS_FOLDER = "uploads";
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

/** How far below the repository a `SKILL.md` is looked for. */
const SKILL_DEPTH = 5;

/** What the state of one import says. */
export interface IImportRecord {
  readonly source: string;
  readonly id: string;
  readonly commit: string | null;
  readonly addedAt: string;
}

/** One import as a list shows it. */
export interface IImportListed extends IImportRecord {
  readonly name: string;
  readonly skills: number;
}

/** What an import would bring, for the person to read before trusting it. */
export interface IImportInspected {
  readonly name: string;
  readonly source: string;
  readonly commit: string | null;
  readonly contents: IBundleContents;
  /** Skill names, at most 50. */
  readonly skillNames: readonly string[];
}

const MANIFEST_PATH = BUNDLE_MANIFESTS[0];
const RECORD_FILE = ".import.json";

/** The folder under which every import lives, whether or not one exists yet. */
export const importsFolderOf = (stateDir: string): string => join(stateDir, IMPORTS_FOLDER);

/** The import folders that can be read as bundles: what `bundles-directory` loads beside the marketplace installs. */
export function importedBundleFolders(stateDir: string): string[] {
  const root = importsFolderOf(stateDir);
  if (!existsSync(root)) {
    return [];
  }
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && manifestOf(join(root, entry.name)) !== null)
    .map((entry) => join(root, entry.name))
    .sort();
}

/** The `SKILL.md` folders under `root`: a folder with one is a skill and is not searched further (its `references/` are not skills). */
function skillFoldersUnder(root: string, depth = 0): string[] {
  if (existsSync(join(root, "SKILL.md"))) {
    return [root];
  }
  if (depth >= SKILL_DEPTH) {
    return [];
  }
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== ".git" && entry.name !== "node_modules")
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => skillFoldersUnder(join(root, entry.name), depth + 1));
}

/** The folders under `root` that hold `*.agent.yaml` files (a zip that is only `agents/`): the same depth as skills. */
function agentFoldersUnder(root: string, depth = 0): string[] {
  const own = readdirSync(root, { withFileTypes: true });
  const here = own.some((entry) => entry.isFile() && entry.name.endsWith(AGENT_FILE_SUFFIX)) ? [root] : [];
  return depth >= SKILL_DEPTH
    ? here
    : [...here, ...own.filter((entry) => entry.isDirectory() && entry.name !== ".git" && entry.name !== "node_modules").sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => agentFoldersUnder(join(root, entry.name), depth + 1))];
}

/** The name an import gets from its source: the repository's name as a bundle name (lowercase words joined by hyphens). */
export function importNameOf(source: string): string {
  const last = source.replace(/[\\/]+$/, "").replace(/\.(git|zip)$/i, "").split(/[\\/:]/).pop() ?? "";
  const name = last.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!BUNDLE_NAME.test(name)) {
    throw new MarketplaceError(MarketplaceErrorCode.Invalid, `"${source}" gives no name a bundle can have: clone it yourself and give the folder a name`);
  }
  return name;
}

/** Where a source is read from: a git URL to clone, a folder to copy or a zip to unpack, and the id the policy matches. */
interface ISourceFound {
  readonly id: string;
  readonly url: string | null;
  readonly folder: string | null;
  readonly zip: string | null;
  /** The source as a person reads it in a list: an uploaded zip is not the path it waited at. */
  readonly shown: string;
}

/** `owner/repo`, a git URL, a folder or a `.zip` file, as the id the policy matches and where to read it from. A zip in the uploads folder is `upload:<name>`. */
function sourceOf(source: string, uploads: string): ISourceFound {
  if (/^[\w.-]+\/[\w.-]+$/.test(source) && !existsSync(source)) {
    return { id: `github:${source}`, url: `https://github.com/${source}.git`, folder: null, zip: null, shown: source };
  }
  if (/^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/.test(source)) {
    return { id: `url:${source}`, url: source, folder: null, zip: null, shown: source };
  }
  if (existsSync(source)) {
    const path = resolve(source);
    if (statSync(path).isDirectory()) {
      return { id: `path:${path}`, url: null, folder: source, zip: null, shown: source };
    }
    if (/\.zip$/i.test(path)) {
      const uploaded = path.startsWith(resolve(uploads) + sep);
      return { id: uploaded ? `upload:${basename(path)}` : `path:${path}`, url: null, folder: null, zip: path, shown: uploaded ? `uploaded ${basename(path)}` : source };
    }
    throw new MarketplaceError(MarketplaceErrorCode.Invalid, `"${source}" is a file that is not a zip: give a folder, a .zip file, owner/repo or a git URL`);
  }
  throw new MarketplaceError(MarketplaceErrorCode.Invalid, `"${source}" is not a folder, a .zip file, owner/repo or a git URL`);
}

/** The imports of a state folder: add, inspect, update, remove, list. Shares the policy, the git runner and the change signal with the marketplace store. */
export class SkillImports {
  constructor(private readonly store: MarketplaceStore) {}

  private get root(): string {
    return importsFolderOf(this.store.stateDir);
  }

  private get uploads(): string {
    return join(this.store.stateDir, UPLOADS_FOLDER);
  }

  /**
   * Keep an uploaded zip where `inspect` and `add` can read it as a source (`<stateDir>/uploads/<id>/<name>.zip`). The page hands the bytes over (a zip it was
   * given, or a folder it zipped); the `ref` that comes back is what it then passes to `inspect` and `add`. What was uploaded and never imported is removed after a day.
   */
  stage(name: string, data: Uint8Array): { readonly ref: string; readonly name: string; readonly bytes: number } {
    if (data.length === 0 || !looksLikeZip(data)) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, "this is not a zip file");
    }
    if (data.length > ZIP_LIMITS.zipBytes) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `the zip is ${data.length} bytes: at most ${ZIP_LIMITS.zipBytes}`);
    }
    this.sweepUploads();
    const plain = basename(name.replaceAll("\\", "/")).replace(/[^\w.-]+/g, "-").replace(/^[-.]+/, "");
    const file = /\.zip$/i.test(plain) && plain.length > 4 ? plain : `${plain === "" ? "skills" : plain}.zip`;
    const dir = join(this.uploads, newId().slice(0, 8));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), data);
    return { ref: join(dir, file), name: importNameOf(file), bytes: data.length };
  }

  /** Remove what was uploaded more than a day ago and never imported. */
  private sweepUploads(): void {
    if (!existsSync(this.uploads)) {
      return;
    }
    const stale = Date.now() - UPLOAD_TTL_MS;
    for (const entry of readdirSync(this.uploads, { withFileTypes: true })) {
      const path = join(this.uploads, entry.name);
      if (entry.isDirectory() && statSync(path).mtimeMs < stale) {
        rmSync(path, { recursive: true, force: true });
      }
    }
  }

  /** The folder an uploaded zip waits in, when `source` is one. */
  private stagedDirOf(source: string): string | null {
    const path = resolve(source);
    return path.startsWith(resolve(this.uploads) + sep) ? dirname(path) : null;
  }

  private recordOf(name: string): IImportRecord {
    const path = join(this.root, name, RECORD_FILE);
    if (!existsSync(path)) {
      throw new MarketplaceError(MarketplaceErrorCode.NotFound, `no skill repository named ${name} is imported`, { name });
    }
    return JSON.parse(readFileSync(path, "utf8")) as IImportRecord;
  }

  list(): readonly IImportListed[] {
    return importedBundleFolders(this.store.stateDir).map((folder) => {
      const name = basename(folder);
      const record = this.recordOf(name);
      return { ...record, name, skills: skillFoldersUnder(join(folder, "src")).length };
    });
  }

  /** Clone `source` into a new temp folder and wrap it as a bundle there; returns the folder and what it holds. The caller removes it or moves it. */
  private prepare(source: string): { dir: string; name: string; record: IImportRecord; contents: IBundleContents; skillNames: string[] } {
    const found = sourceOf(source, this.uploads);
    this.store.allowed(found.id);
    const name = importNameOf(source);
    const dir = this.store.tempDir();
    try {
      const src = join(dir, "src");
      let commit: string | null = null;
      if (found.url !== null) {
        this.store.run(["clone", "--depth", "1", found.url, src]);
        commit = this.store.run(["rev-parse", "HEAD"], src);
      } else if (found.zip !== null) {
        extractZip(readFileSync(found.zip), src);
      } else {
        cpSync(found.folder!, src, { recursive: true, filter: (path) => !path.split(sep).includes(".git") });
      }
      rmSync(join(src, ".git"), { recursive: true, force: true });
      const skillFolders = skillFoldersUnder(src);
      // a source with no skill but agent files (a zip that is only `agents/`) is a bundle of agents
      const agentFolders = skillFolders.length === 0 ? agentFoldersUnder(src) : [];
      if (skillFolders.length === 0 && agentFolders.length === 0) {
        const hint = CATALOGUE_FILES.some((file) => existsSync(join(src, file))) ? ": it is a marketplace, add it as one" : "";
        throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${source} has no SKILL.md and no ${AGENT_FILE_SUFFIX} file within ${SKILL_DEPTH} folders: it is not a skill repository${hint}`);
      }
      // the folders that hold skill folders (a skill at the repository's root is its own folder), as paths inside the bundle
      const holders = [...new Set(skillFolders.map((folder) => (folder === src ? src : dirname(folder))))].map((folder) => relative(dir, folder).split(sep).join("/"));
      const agents = agentFolders.map((folder) => relative(dir, folder).split(sep).join("/"));
      writeJson(join(dir, MANIFEST_PATH), { name, version: commit === null ? "0" : commit.slice(0, 12), description: `${agents.length === 0 ? "Skills" : "Agents"} imported from ${found.shown}`, ...(agents.length === 0 ? { skills: holders } : { agents }) });
      const record: IImportRecord = { source: found.shown, id: found.id, commit, addedAt: this.store.now() };
      writeJson(join(dir, RECORD_FILE), record);
      return {
        dir,
        name,
        record,
        contents: bundleContents(dir),
        skillNames: skillFolders.map((folder) => basename(folder === src ? name : folder)).slice(0, 50),
      };
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }

  /** What importing `source` would bring, without keeping anything. */
  inspect(source: string): IImportInspected {
    const prepared = this.prepare(source);
    rmSync(prepared.dir, { recursive: true, force: true });
    return { name: prepared.name, source, commit: prepared.record.commit, contents: prepared.contents, skillNames: prepared.skillNames };
  }

  /** Import `source`. Without `trusted` it refuses with `needs_trust`, whose details say what the repository ships. Returns the name it loads as. */
  add(source: string, options: { readonly trusted?: boolean } = {}): { readonly name: string; readonly skills: number; readonly changed: boolean } {
    const prepared = this.prepare(source);
    try {
      if (options.trusted !== true) {
        throw new MarketplaceError(
          MarketplaceErrorCode.NeedsTrust,
          `${source} must be trusted before it is imported: it ships ${prepared.contents.skills} skill(s) and ${prepared.contents.scripts.length} script file(s)`,
          { spec: source, source: prepared.record.id, commit: prepared.record.commit, contents: prepared.contents },
        );
      }
      const target = join(this.root, safeKey(prepared.name));
      if (existsSync(target)) {
        throw new MarketplaceError(MarketplaceErrorCode.Already, `a skill repository named ${prepared.name} is already imported`, { name: prepared.name });
      }
      mkdirSync(this.root, { recursive: true });
      moveDir(prepared.dir, target);
      // an uploaded zip has done its work: what is imported is the unpacked copy
      const staged = this.stagedDirOf(source);
      if (staged !== null) {
        rmSync(staged, { recursive: true, force: true });
      }
      this.store.changed();
      return { name: prepared.name, skills: prepared.contents.skills, changed: true };
    } catch (error) {
      rmSync(prepared.dir, { recursive: true, force: true });
      throw error;
    }
  }

  /** Fetch an import again, as `add` does, and replace the old copy. Needs `trusted` like an import. */
  update(name: string, options: { readonly trusted?: boolean } = {}): { readonly name: string; readonly skills: number; readonly changed: boolean } {
    const record = this.recordOf(name);
    if (record.id.startsWith("upload:")) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${name} was uploaded as a file: remove it and upload the new zip to replace it`, { name });
    }
    const prepared = this.prepare(record.source);
    try {
      if (options.trusted !== true) {
        throw new MarketplaceError(
          MarketplaceErrorCode.NeedsTrust,
          `${record.source} must be trusted before it is updated: it ships ${prepared.contents.skills} skill(s) and ${prepared.contents.scripts.length} script file(s)`,
          { spec: name, source: record.id, commit: prepared.record.commit, contents: prepared.contents },
        );
      }
      const target = join(this.root, name);
      const changed = prepared.record.commit === null || prepared.record.commit !== record.commit;
      rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      moveDir(prepared.dir, target);
      this.store.changed();
      return { name, skills: prepared.contents.skills, changed };
    } catch (error) {
      rmSync(prepared.dir, { recursive: true, force: true });
      throw error;
    }
  }

  remove(name: string): void {
    this.recordOf(name);
    rmSync(join(this.root, name), { recursive: true, force: true });
    this.store.changed();
  }
}
