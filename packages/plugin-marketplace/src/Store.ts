import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";

import { HARNESS_NAME } from "@agent-harness/core";
import { GitError, runGit as sharedGit } from "@agent-harness/plugin-projects/Git";

import { bundleContents, manifestOf, readManifest } from "./Bundle";
import type { IBundleContents } from "./Bundle";

/**
 * The marketplace (docs/MARKETPLACE.md): catalogues of bundles, where a bundle is fetched from, what is installed and where.
 *
 * - A **marketplace** is a folder or a git repository with `.claude-plugin/marketplace.json`: `{ "name", "plugins": [{ "name", "source", "description", "version" }] }`.
 * - A plugin **source** is `"./relative/path"` inside the marketplace, or `{ source: "github", repo, ref?, sha? }`, `{ source: "url", url, ref?, sha? }`,
 *   `{ source: "git-subdir", url, path, ref?, sha? }`. An npm source is refused (not supported).
 * - **State** is files: the marketplaces and the cache under `stateDir`; what is installed in `installed.json` (scope `user`), `<project>/.agent-harness/plugins.json`
 *   (scope `project`, kept in the repository) and `<project>/.agent-harness/plugins.local.json` (scope `local`, not). The most specific scope that names a plugin decides if it is on.
 * - **Trust**: installing or updating needs `trusted: true` (the command asks the person first, after `needs_trust` has told them what the bundle ships); a source can be
 *   pinned with `sha` (a clone that is at another commit is refused, and an update never moves it); a deployment's `policy` allows or blocks sources by pattern.
 */

export const MarketplaceErrorCode = {
  SourceNotAllowed: "source_not_allowed",
  NotFound: "not_found",
  NeedsTrust: "needs_trust",
  Invalid: "invalid",
  PinMismatch: "pin_mismatch",
  UnsupportedSource: "unsupported_source",
  GitFailed: "git_failed",
  Already: "already",
  InUse: "in_use",
  /** A release lookup or a download failed (a rate limit is named in the message). */
  ReleaseFailed: "release_failed",
  /** The sha256 of a downloaded asset is not the pinned one. */
  HashMismatch: "hash_mismatch",
  /** `plugin.json` is missing or invalid, its id does not match, or the entry is not a single JS file. */
  ManifestInvalid: "manifest_invalid",
} as const;
export type MarketplaceErrorCode = (typeof MarketplaceErrorCode)[keyof typeof MarketplaceErrorCode];

export class MarketplaceError extends Error {
  constructor(
    readonly code: MarketplaceErrorCode,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "MarketplaceError";
  }
}

export const Scope = { User: "user", Project: "project", Local: "local" } as const;
export type Scope = (typeof Scope)[keyof typeof Scope];

/** The folder of a project that holds its `project` and `local` install state. */
export const PROJECT_STATE_FOLDER = `.${HARNESS_NAME}`;

const SCOPES_BY_PRECEDENCE: readonly Scope[] = [Scope.Local, Scope.Project, Scope.User];

// ── the catalogue file ──────────────────────────────────────────────────────────────────────────────────────────────

const SourceSchema = z.union([
  z.string().startsWith("./"),
  z.object({ source: z.literal("local"), path: z.string().startsWith("./") }),
  z.object({ source: z.literal("github"), repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/), ref: z.string().optional(), sha: z.string().optional() }),
  z.object({ source: z.literal("url"), url: z.string().min(1), ref: z.string().optional(), sha: z.string().optional() }),
  z.object({ source: z.literal("git-subdir"), url: z.string().min(1), path: z.string().min(1), ref: z.string().optional(), sha: z.string().optional() }),
  z.object({ source: z.literal("npm"), package: z.string().min(1), version: z.string().optional() }),
]);
export type PluginSource = z.infer<typeof SourceSchema>;

const CatalogueSchema = z.looseObject({
  name: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "a lowercase name of words joined by hyphens"),
  plugins: z.array(z.looseObject({ name: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/), source: SourceSchema, description: z.string().optional(), version: z.string().optional() })),
});

/** Where a catalogue may be: Claude Code's place first, then Codex's. */
export const CATALOGUE_FILES = [join(".claude-plugin", "marketplace.json"), join(".agents", "plugins", "marketplace.json")] as const;

/** The catalogue of community engine plugins: a list of `{ id, title, author, description, repo, category }`. */
export const COMMUNITY_CATALOGUE_FILE = "community-plugins.json";

// ── state files ─────────────────────────────────────────────────────────────────────────────────────────────────────

const MarketplacesFile = z.object({
  version: z.literal(1),
  marketplaces: z.record(z.string(), z.object({ source: z.string(), kind: z.enum(["directory", "git"]), location: z.string(), addedAt: z.string() })),
});
type MarketplacesFile = z.infer<typeof MarketplacesFile>;

const InstalledFile = z.object({
  version: z.literal(1),
  plugins: z.record(
    z.string(),
    z.object({
      version: z.string(),
      key: z.string(),
      commit: z.string().nullable(),
      enabled: z.boolean(),
      source: z.string(),
      installedAt: z.string(),
      /** A record without a type is a bundle. */
      type: z.enum(["bundle", "engine"]).optional(),
      /** Engine only: the absolute path of the entry file, the sha256 of that file, and the capabilities the person approved. */
      entry: z.string().optional(),
      assetSha256: z.string().optional(),
      approvedCapabilities: z.array(z.string()).optional(),
    }),
  ),
});
type InstalledFile = z.infer<typeof InstalledFile>;

function readJson<T>(path: string, schema: z.ZodType<T>, empty: T): T {
  if (!existsSync(path)) {
    return empty;
  }
  try {
    return schema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${path} cannot be read: ${error instanceof Error ? error.message : String(error)}`, { path });
  }
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

// ── options, git, policy ────────────────────────────────────────────────────────────────────────────────────────────

/** Runs git with `args` in `cwd` and returns its output; throws `git_failed` with git's own message. */
export type GitRunner = (args: readonly string[], cwd?: string) => string;

/** The shared git runner (`plugin-projects/Git`), with its failure as a `MarketplaceError`. */
export const runGit: GitRunner = (args, cwd) => {
  try {
    return sharedGit(args, cwd);
  } catch (error) {
    if (error instanceof GitError) throw new MarketplaceError(MarketplaceErrorCode.GitFailed, error.message, { args: [...args] });
    throw error;
  }
};

/** The subset of `fetch` the engine installer uses: a GET that returns bytes or JSON. */
export type FetchLike = (
  url: string,
  init?: { readonly headers?: Readonly<Record<string, string>>; readonly signal?: AbortSignal },
) => Promise<{ readonly ok: boolean; readonly status: number; arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown> }>;

/** What a deployment allows (managed policy): sources are matched by pattern (`*` is any run of characters) against `github:owner/repo`, `url:<url>` and `path:<absolute path>`. */
export interface IMarketplacePolicy {
  /** When given, only a source that matches one of these is accepted. */
  readonly allowedSources?: readonly string[];
  /** A source that matches one of these is refused, whatever `allowedSources` says. */
  readonly blockedSources?: readonly string[];
}

export interface IMarketplaceOptions {
  /** Where the marketplaces, the cache and the user's install state live. */
  readonly stateDir: string;
  /** The project the `project` and `local` scopes belong to; left out, those scopes are refused. */
  readonly project?: string | null;
  readonly policy?: IMarketplacePolicy;
  readonly git?: GitRunner;
  /** The network seam of the engine installer (default: the global `fetch`). A test passes a table of url to body. */
  readonly fetch?: FetchLike;
  /** Called after anything that changes what is installed or enabled. */
  readonly onChange?: () => void;
  readonly now?: () => Date;
}

const matches = (pattern: string, text: string): boolean => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(text);

// ── the store ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface IPluginListed {
  readonly plugin: string;
  readonly marketplace: string;
  readonly description: string;
  readonly version: string | null;
  readonly installed: readonly Scope[];
}

export interface IInstalled {
  readonly spec: string;
  /** `bundle` (a folder of skills and commands) or `engine` (one prebuilt JS file the kernel mounts). */
  readonly type: "bundle" | "engine";
  /** Engine only: where it comes from (`github:owner/repo`) and the entry file. */
  readonly source?: string;
  readonly entry?: string;
  readonly assetSha256?: string;
  readonly approvedCapabilities?: readonly string[];
  readonly scope: Scope;
  readonly version: string;
  readonly commit: string | null;
  readonly enabled: boolean;
  /** Where its bundle is on this machine, and whether it is there (a project's file can name a plugin this machine has not installed). */
  readonly installPath: string;
  readonly present: boolean;
}

export interface IInstallResult {
  readonly spec: string;
  readonly scope: Scope;
  readonly version: string;
  readonly commit: string | null;
  readonly installPath: string;
  readonly contents: IBundleContents;
  /** False when the same version was already installed in this scope. */
  readonly changed: boolean;
}

const specOf = (plugin: string, marketplace: string): string => `${plugin}@${marketplace}`;

function parseSpec(spec: string): { plugin: string; marketplace: string } {
  const at = spec.lastIndexOf("@");
  if (at <= 0 || at === spec.length - 1) {
    throw new MarketplaceError(MarketplaceErrorCode.Invalid, `"${spec}" is not plugin@marketplace`);
  }
  return { plugin: spec.slice(0, at), marketplace: spec.slice(at + 1) };
}

export const safeKey = (text: string): string => text.replace(/[^A-Za-z0-9._-]/g, "_");

export class MarketplaceStore {
  private readonly git: GitRunner;

  /** Run git as the store does (the same runner: long paths on, no prompts). */
  run(args: readonly string[], cwd?: string): string {
    return this.git(args, cwd);
  }

  /** Where the state files live (the imports of skill repositories sit beside them). */
  get stateDir(): string {
    return this.options.stateDir;
  }

  /** The scopes this store may write: `user`, and `project` and `local` when it has a project. */
  get scopes(): readonly Scope[] {
    return this.options.project === undefined || this.options.project === null ? [Scope.User] : [Scope.User, Scope.Project, Scope.Local];
  }

  constructor(private readonly options: IMarketplaceOptions) {
    this.git = options.git ?? runGit;
  }

  /** The time stamp the state files carry (the options' clock, so a test can fix it). */
  now(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  /** Where git sources and bundles are cached under the state folder. */
  get cache(): string {
    return join(this.options.stateDir, "cache");
  }

  /** The network seam (default: the global `fetch`). */
  get fetcher(): FetchLike {
    return this.options.fetch ?? ((url, init) => fetch(url, init));
  }

  /** Where engine plugins are cached: `<cache>/engine/<id>/<version>/`. */
  get engineCache(): string {
    return join(this.cache, "engine");
  }

  /** Record an engine install in the user scope. The install state owns `enabled`; a new install starts off until the person turns it on. */
  recordEngine(spec: string, record: { readonly version: string; readonly source: string; readonly entry: string; readonly assetSha256: string; readonly approvedCapabilities: readonly string[]; readonly enabled?: boolean }): void {
    const state = this.installedIn(Scope.User);
    const before = state.plugins[spec];
    state.plugins[spec] = {
      version: record.version,
      key: safeKey(record.version),
      commit: null,
      enabled: record.enabled ?? before?.enabled ?? false,
      source: record.source,
      installedAt: this.now(),
      type: "engine",
      entry: record.entry,
      assetSha256: record.assetSha256,
      approvedCapabilities: [...record.approvedCapabilities],
    };
    writeJson(this.statePath(Scope.User), state);
    this.changed();
  }

  /** The installed engine plugins, with their state. */
  listEngine(): readonly IInstalled[] {
    return this.listInstalled().filter((one) => one.type === "engine");
  }

  private get marketplacesPath(): string {
    return join(this.options.stateDir, "marketplaces.json");
  }

  private statePath(scope: Scope): string {
    if (scope === Scope.User) {
      return join(this.options.stateDir, "installed.json");
    }
    if (this.options.project === undefined || this.options.project === null) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `the ${scope} scope needs a project: none is set`);
    }
    return join(this.options.project, PROJECT_STATE_FOLDER, scope === Scope.Project ? "plugins.json" : "plugins.local.json");
  }

  private installedIn(scope: Scope): InstalledFile {
    return readJson(this.statePath(scope), InstalledFile, { version: 1, plugins: {} });
  }

  private marketplaces(): MarketplacesFile {
    return readJson(this.marketplacesPath, MarketplacesFile, { version: 1, marketplaces: {} });
  }

  /** Tell the bundles plugin that what is installed changed. */
  changed(): void {
    this.options.onChange?.();
  }

  /** Refuse a source (`github:owner/repo`, `url:<url>`, `path:<absolute>`) the deployment's policy does not allow. */
  allowed(id: string): void {
    const policy = this.options.policy;
    if (policy?.blockedSources?.some((pattern) => matches(pattern, id)) === true) {
      throw new MarketplaceError(MarketplaceErrorCode.SourceNotAllowed, `${id} is blocked by this deployment's policy`, { source: id });
    }
    if (policy?.allowedSources !== undefined && !policy.allowedSources.some((pattern) => matches(pattern, id))) {
      throw new MarketplaceError(MarketplaceErrorCode.SourceNotAllowed, `${id} is not a source this deployment's policy allows`, { source: id });
    }
  }

  // ── marketplaces ───────────────────────────────────────────────────────────────────────────────────────────────

  /** Add a marketplace: a folder with a catalogue (used where it is), `owner/repo` on GitHub, or a git URL (cloned into the cache). */
  addMarketplace(source: string): { readonly name: string; readonly plugins: number } {
    const local = resolve(source);
    let kind: "directory" | "git";
    let id: string;
    let gitUrl = "";
    if (existsSync(local) && statSync(local).isDirectory()) {
      kind = "directory";
      id = `path:${local}`;
    } else if (/^[\w.-]+\/[\w.-]+$/.test(source)) {
      kind = "git";
      id = `github:${source}`;
      gitUrl = `https://github.com/${source}.git`;
    } else if (/^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/.test(source)) {
      kind = "git";
      id = `url:${source}`;
      gitUrl = source;
    } else {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `"${source}" is not a folder, owner/repo or a git URL`);
    }
    this.allowed(id);
    let location = local;
    let temp: string | null = null;
    if (kind === "git") {
      temp = this.tempDir();
      this.git(["clone", "--depth", "1", gitUrl, temp]);
      location = temp;
    }
    try {
      const catalogue = this.readCatalogue(location);
      const known = this.marketplaces();
      if (known.marketplaces[catalogue.name] !== undefined) {
        throw new MarketplaceError(MarketplaceErrorCode.Already, `a marketplace named ${catalogue.name} is already added`, { name: catalogue.name });
      }
      if (temp !== null) {
        location = join(this.cache, "marketplaces", safeKey(catalogue.name));
        mkdirSync(dirname(location), { recursive: true });
        rmSync(location, { recursive: true, force: true });
        renameSync(temp, location);
        temp = null;
      }
      known.marketplaces[catalogue.name] = { source, kind, location, addedAt: this.now() };
      writeJson(this.marketplacesPath, known);
      this.changed();
      return { name: catalogue.name, plugins: catalogue.plugins.length };
    } finally {
      if (temp !== null) {
        rmSync(temp, { recursive: true, force: true });
      }
    }
  }

  private readCatalogue(location: string): z.infer<typeof CatalogueSchema> {
    const path = CATALOGUE_FILES.map((one) => join(location, one)).find((one) => existsSync(one));
    if (path === undefined) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${location} has no ${CATALOGUE_FILES.join(" or ")}: this is not a marketplace`);
    }
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    const made = CatalogueSchema.safeParse(json);
    if (!made.success) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${path}: ${made.error.issues.map((issue) => `${issue.path.join(".") || "catalogue"}: ${issue.message}`).join("; ")}`);
    }
    return made.data;
  }

  listMarketplaces(): readonly { readonly name: string; readonly source: string; readonly kind: string; readonly plugins: number }[] {
    return Object.entries(this.marketplaces().marketplaces).map(([name, one]) => ({ name, source: one.source, kind: one.kind, plugins: this.readCatalogue(one.location).plugins.length }));
  }

  /** Fetch a git marketplace again (a folder marketplace is read where it is). Returns the plugins it lists now. */
  updateMarketplace(name: string): { readonly name: string; readonly plugins: number } {
    const one = this.marketplace(name);
    if (one.kind === "git") {
      this.git(["pull", "--ff-only"], one.location);
    }
    this.changed();
    return { name, plugins: this.readCatalogue(one.location).plugins.length };
  }

  /** Remove a marketplace. Refused while something installed came from it. */
  removeMarketplace(name: string): void {
    const one = this.marketplace(name);
    const using = this.listInstalled().filter((entry) => parseSpec(entry.spec).marketplace === name);
    if (using.length > 0) {
      throw new MarketplaceError(MarketplaceErrorCode.InUse, `${name} still has ${using.length} plugin(s) installed: ${using.map((entry) => entry.spec).join(", ")}`, { installed: using.map((entry) => entry.spec) });
    }
    const known = this.marketplaces();
    delete known.marketplaces[name];
    writeJson(this.marketplacesPath, known);
    if (one.kind === "git") {
      rmSync(one.location, { recursive: true, force: true });
    }
    this.changed();
  }

  private marketplace(name: string): MarketplacesFile["marketplaces"][string] {
    const one = this.marketplaces().marketplaces[name];
    if (one === undefined) {
      throw new MarketplaceError(MarketplaceErrorCode.NotFound, `no marketplace named ${name}`, { name });
    }
    return one;
  }

  /** The plugins the marketplaces list (all, or one marketplace's), with the scopes each is installed in. */
  listPlugins(marketplace?: string): readonly IPluginListed[] {
    const installed = this.listInstalled();
    return Object.entries(this.marketplaces().marketplaces)
      .filter(([name]) => marketplace === undefined || name === marketplace)
      .flatMap(([name, one]) =>
        this.readCatalogue(one.location).plugins.map((plugin) => ({
          plugin: plugin.name,
          marketplace: name,
          description: plugin.description ?? "",
          version: plugin.version ?? null,
          installed: installed.filter((entry) => entry.spec === specOf(plugin.name, name)).map((entry) => entry.scope),
        })),
      );
  }

  // ── installing ─────────────────────────────────────────────────────────────────────────────────────────────────

  /** A new empty folder under the cache, for a fetch that is not yet accepted. */
  tempDir(): string {
    mkdirSync(join(this.cache, "tmp"), { recursive: true });
    return mkdtempSync(join(this.cache, "tmp", "t-"));
  }

  private entryOf(spec: string): { plugin: z.infer<typeof CatalogueSchema>["plugins"][number]; marketplace: string; root: string } {
    const { plugin, marketplace } = parseSpec(spec);
    const one = this.marketplace(marketplace);
    const found = this.readCatalogue(one.location).plugins.find((candidate) => candidate.name === plugin);
    if (found === undefined) {
      throw new MarketplaceError(MarketplaceErrorCode.NotFound, `${marketplace} lists no plugin named ${plugin}`, { spec });
    }
    return { plugin: found, marketplace, root: one.location };
  }

  /** Put the bundle `entry` names into a new temp folder; returns it, the commit it is at (git sources) and an id of the source for the policy. */
  private materialize(entry: z.infer<typeof CatalogueSchema>["plugins"][number], root: string): { dir: string; commit: string | null; sourceId: string } {
    const source = entry.source;
    const target = this.tempDir();
    try {
      if (typeof source === "string" || source.source === "local") {
        const relativePath = typeof source === "string" ? source : source.path;
        const from = resolve(root, relativePath);
        const out = relative(resolve(root), from);
        if (out === ".." || out.startsWith(`..${sep}`) || isAbsolute(out)) {
          throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${relativePath} leaves the marketplace folder`);
        }
        cpSync(from, target, { recursive: true, filter: (path) => !path.split(sep).includes(".git") });
        return { dir: target, commit: null, sourceId: `path:${from}` };
      }
      if (source.source === "npm") {
        throw new MarketplaceError(MarketplaceErrorCode.UnsupportedSource, "an npm source is not supported: use a relative path, github, url or git-subdir");
      }
      const url = source.source === "github" ? `https://github.com/${source.repo}.git` : source.url;
      const sourceId = source.source === "github" ? `github:${source.repo}` : `url:${source.url}`;
      this.allowed(sourceId);
      const clone = this.tempDir();
      try {
        this.git(["clone", ...(source.sha === undefined ? ["--depth", "1"] : []), ...(source.ref === undefined ? [] : ["--branch", source.ref]), url, clone]);
        if (source.sha !== undefined) {
          this.git(["checkout", "--detach", source.sha], clone);
        }
        const commit = this.git(["rev-parse", "HEAD"], clone);
        if (source.sha !== undefined && !commit.startsWith(source.sha) && !source.sha.startsWith(commit)) {
          throw new MarketplaceError(MarketplaceErrorCode.PinMismatch, `${sourceId} is at ${commit}, not the pinned ${source.sha}`, { commit, sha: source.sha });
        }
        const from = source.source === "git-subdir" ? resolve(clone, source.path) : clone;
        const out = relative(resolve(clone), from);
        if (out === ".." || out.startsWith(`..${sep}`) || isAbsolute(out)) {
          throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${source.source === "git-subdir" ? source.path : ""} leaves the repository`);
        }
        cpSync(from, target, { recursive: true, filter: (path) => !path.split(sep).includes(".git") });
        return { dir: target, commit, sourceId };
      } finally {
        rmSync(clone, { recursive: true, force: true });
      }
    } catch (error) {
      rmSync(target, { recursive: true, force: true });
      throw error;
    }
  }

  private fetched(spec: string, trusted: boolean): { key: string; version: string; commit: string | null; contents: IBundleContents; installPath: string; sourceId: string; temp: string } {
    const { plugin, marketplace } = parseSpec(spec);
    const { plugin: entry, root } = this.entryOf(spec);
    // Codex catalogues carry a policy per plugin: one that is not available is not installed
    const installation = (entry["policy"] as { installation?: unknown } | undefined)?.installation;
    if (installation !== undefined && installation !== "AVAILABLE") {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${spec} is ${String(installation)} in its catalogue's policy, not AVAILABLE`, { spec });
    }
    const { dir, commit, sourceId } = this.materialize(entry, root);
    try {
      if (manifestOf(dir) === null) {
        writeEntryManifest(dir, entry);
      }
      const manifest = readManifest(dir);
      if (manifest.name !== plugin) {
        throw new MarketplaceError(MarketplaceErrorCode.Invalid, `the catalogue lists ${plugin}, but its bundle is named ${manifest.name}`, { spec });
      }
      const contents = bundleContents(dir);
      if (!trusted) {
        throw new MarketplaceError(MarketplaceErrorCode.NeedsTrust, `${spec} must be trusted before it is installed: it ships ${contents.skills} skill(s), ${contents.commands} command(s) and ${contents.scripts.length} script file(s)`, {
          spec,
          source: sourceId,
          commit,
          contents,
        });
      }
      const version = manifest.version ?? entry.version ?? (commit === null ? "0" : commit.slice(0, 12));
      const key = safeKey(commit === null ? version : `${version}-${commit.slice(0, 12)}`);
      return { key, version, commit, contents, installPath: join(this.cache, "plugins", safeKey(marketplace), safeKey(plugin), key), sourceId, temp: dir };
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }

  /** What `spec` would install, without installing it: its source, the commit and what it ships. The person reads this before trusting it. */
  inspect(spec: string): { readonly spec: string; readonly source: string; readonly commit: string | null; readonly version: string; readonly contents: IBundleContents } {
    const got = this.fetched(spec, true);
    rmSync(got.temp, { recursive: true, force: true });
    return { spec, source: got.sourceId, commit: got.commit, version: got.version, contents: got.contents };
  }

  /** Install `plugin@marketplace` in `scope`. Without `trusted` it refuses with `needs_trust`, whose details say what the bundle ships. */
  install(spec: string, options: { readonly scope?: Scope; readonly trusted?: boolean } = {}): IInstallResult {
    const scope = options.scope ?? Scope.User;
    const state = this.installedIn(scope);
    const got = this.fetched(spec, options.trusted === true);
    if (existsSync(got.installPath)) {
      rmSync(got.temp, { recursive: true, force: true });
    } else {
      mkdirSync(dirname(got.installPath), { recursive: true });
      renameSync(got.temp, got.installPath);
    }
    const before = state.plugins[spec];
    state.plugins[spec] = { version: got.version, key: got.key, commit: got.commit, enabled: before?.enabled ?? true, source: got.sourceId, installedAt: this.now() };
    writeJson(this.statePath(scope), state);
    if (before !== undefined && before.key !== got.key) {
      this.collect(spec, before.key);
    }
    this.changed();
    return { spec, scope, version: got.version, commit: got.commit, installPath: got.installPath, contents: got.contents, changed: before?.key !== got.key };
  }

  /** Fetch `spec` again and move it to what the marketplace lists now (a source pinned with `sha` stays where it is). Needs `trusted` like an install. */
  update(spec: string, options: { readonly scope?: Scope; readonly trusted?: boolean } = {}): IInstallResult {
    const scope = options.scope ?? this.scopeOf(spec);
    if (this.installedIn(scope).plugins[spec] === undefined) {
      throw new MarketplaceError(MarketplaceErrorCode.NotFound, `${spec} is not installed in the ${scope} scope`, { spec, scope });
    }
    return this.install(spec, { scope, ...(options.trusted === undefined ? {} : { trusted: options.trusted }) });
  }

  private scopeOf(spec: string): Scope {
    const found = SCOPES_BY_PRECEDENCE.find((scope) => this.safeInstalled(scope)?.plugins[spec] !== undefined);
    if (found === undefined) {
      throw new MarketplaceError(MarketplaceErrorCode.NotFound, `${spec} is not installed`, { spec });
    }
    return found;
  }

  private safeInstalled(scope: Scope): InstalledFile | null {
    try {
      return this.installedIn(scope);
    } catch (error) {
      if (error instanceof MarketplaceError && error.code === MarketplaceErrorCode.Invalid && scope !== Scope.User && (this.options.project ?? null) === null) {
        return null;
      }
      throw error;
    }
  }

  /** Delete the cached bundle `key` of `spec` when no scope uses it any more. */
  private collect(spec: string, key: string): void {
    const used = SCOPES_BY_PRECEDENCE.some((scope) => this.safeInstalled(scope)?.plugins[spec]?.key === key);
    if (!used) {
      const { plugin, marketplace } = parseSpec(spec);
      rmSync(join(this.cache, "plugins", safeKey(marketplace), safeKey(plugin), key), { recursive: true, force: true });
    }
  }

  uninstall(spec: string, scope?: Scope): void {
    const at = scope ?? this.scopeOf(spec);
    const state = this.installedIn(at);
    const held = state.plugins[spec];
    if (held === undefined) {
      throw new MarketplaceError(MarketplaceErrorCode.NotFound, `${spec} is not installed in the ${at} scope`, { spec, scope: at });
    }
    delete state.plugins[spec];
    writeJson(this.statePath(at), state);
    this.collect(spec, held.key);
    this.changed();
  }

  setEnabled(spec: string, enabled: boolean, scope?: Scope): void {
    const at = scope ?? this.scopeOf(spec);
    const state = this.installedIn(at);
    const held = state.plugins[spec];
    if (held === undefined) {
      throw new MarketplaceError(MarketplaceErrorCode.NotFound, `${spec} is not installed in the ${at} scope`, { spec, scope: at });
    }
    state.plugins[spec] = { ...held, enabled };
    writeJson(this.statePath(at), state);
    this.changed();
  }

  /** What is installed, in every scope that can be read. */
  listInstalled(): readonly IInstalled[] {
    return SCOPES_BY_PRECEDENCE.flatMap((scope) => {
      const state = this.safeInstalled(scope);
      return state === null ? [] : installedList(this.options.stateDir, scope, state);
    });
  }

  /** The folders of the bundles that are on: the most specific scope that names a plugin decides, and a bundle that is not on this machine is left out. */
  enabledBundles(): readonly string[] {
    return enabledBundleFolders(this.options.stateDir, this.options.project ?? null);
  }
}

/**
 * A catalogue entry can be the plugin itself (Claude Code's `"strict": false`, as Anthropic's skills repository writes it): no manifest in the folder, and the entry
 * lists the `skills` and `commands` it takes (paths inside the folder). Write the manifest the entry stands for into the cached copy, so it reads like any bundle.
 */
function writeEntryManifest(dir: string, entry: z.infer<typeof CatalogueSchema>["plugins"][number]): void {
  const listOf = (given: unknown): string[] | undefined => (typeof given === "string" ? [given] : Array.isArray(given) && given.every((one) => typeof one === "string") ? (given as string[]) : undefined);
  const skills = listOf(entry["skills"]);
  const commands = listOf(entry["commands"]);
  writeJson(join(dir, BUNDLE_MANIFEST_WRITTEN), {
    name: entry.name,
    ...(entry.version === undefined ? {} : { version: entry.version }),
    ...(entry.description === undefined ? {} : { description: entry.description }),
    ...(skills === undefined ? {} : { skills }),
    ...(commands === undefined ? {} : { commands }),
  });
}

/** Where a manifest made from a catalogue entry is written. */
const BUNDLE_MANIFEST_WRITTEN = join(".claude-plugin", "plugin.json");

function installedList(stateDir: string, scope: Scope, state: InstalledFile): IInstalled[] {
  return Object.entries(state.plugins).map(([spec, one]) => {
    const { plugin, marketplace } = parseSpec(spec);
    const installPath = join(stateDir, "cache", "plugins", safeKey(marketplace), safeKey(plugin), one.key);
    if (one.type === "engine" && one.entry !== undefined) {
      return {
        spec,
        type: "engine" as const,
        scope,
        version: one.version,
        commit: null,
        enabled: one.enabled,
        installPath: dirname(one.entry),
        present: existsSync(one.entry),
        entry: one.entry,
        source: one.source,
        ...(one.assetSha256 === undefined ? {} : { assetSha256: one.assetSha256 }),
        approvedCapabilities: one.approvedCapabilities ?? [],
      };
    }
    return { spec, type: "bundle" as const, scope, version: one.version, commit: one.commit, enabled: one.enabled, installPath, present: manifestOf(installPath) !== null };
  });
}

/** What the bundle loader reads: no store, no git, only the state files. A file that cannot be read is skipped. */
export function enabledBundleFolders(stateDir: string, project: string | null): string[] {
  const decided = new Map<string, IInstalled>();
  for (const scope of SCOPES_BY_PRECEDENCE) {
    let state: InstalledFile;
    try {
      const path = scope === Scope.User ? join(stateDir, "installed.json") : project === null ? null : join(project, PROJECT_STATE_FOLDER, scope === Scope.Project ? "plugins.json" : "plugins.local.json");
      if (path === null) {
        continue;
      }
      state = readJson(path, InstalledFile, { version: 1, plugins: {} });
    } catch {
      continue;
    }
    for (const one of installedList(stateDir, scope, state)) {
      if (!decided.has(one.spec)) {
        decided.set(one.spec, one);
      }
    }
  }
  return [...decided.values()].filter((one) => one.type === "bundle" && one.enabled && one.present).map((one) => one.installPath).sort();
}
