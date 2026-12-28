import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";

import { getMarketplaceBindings } from "./HostBindings";
export { PROJECT_STATE_FOLDER } from "./HostBindings";
import { GitError, runGitAsync } from "@agent-harness/plugin-sdk";

import { bundleContents, manifestOf, readManifest } from "./Bundle";
import type { IBundleContents } from "./Bundle";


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
  ReleaseFailed: "release_failed",
  HashMismatch: "hash_mismatch",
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

const projectStateFolder = (): string => '.' + getMarketplaceBindings().HARNESS_NAME;

const SCOPES_BY_PRECEDENCE: readonly Scope[] = [Scope.Local, Scope.Project, Scope.User];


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

export const CATALOGUE_FILES = [join(".claude-plugin", "marketplace.json"), join(".agents", "plugins", "marketplace.json")] as const;

export const COMMUNITY_CATALOGUE_FILE = "community-plugins.json";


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
      type: z.enum(["bundle", "engine"]).optional(),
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


export type GitRunner = (args: readonly string[], cwd?: string) => Promise<string>;

/** Clone and pull can take minutes; the shared blocking default is short, so this caller names its own limit. */
export const MARKETPLACE_GIT_TIMEOUT_MS = 120_000;

export const runGit: GitRunner = async (args, cwd) => {
  try {
    return await runGitAsync(args, cwd, { timeoutMs: MARKETPLACE_GIT_TIMEOUT_MS });
  } catch (error) {
    if (error instanceof GitError) throw new MarketplaceError(MarketplaceErrorCode.GitFailed, error.message, { args: [...args] });
    throw error;
  }
};

export type FetchLike = (
  url: string,
  init?: { readonly headers?: Readonly<Record<string, string>>; readonly signal?: AbortSignal },
) => Promise<{ readonly ok: boolean; readonly status: number; arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown> }>;

export interface IMarketplacePolicy {
  readonly allowedSources?: readonly string[];
  readonly blockedSources?: readonly string[];
}

export interface IMarketplaceOptions {
  readonly stateDir: string;
  readonly project?: string | null;
  readonly policy?: IMarketplacePolicy;
  readonly git?: GitRunner;
  readonly fetch?: FetchLike;
  readonly onChange?: () => void;
  readonly now?: () => Date;
}

const matches = (pattern: string, text: string): boolean => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(text);


export interface IPluginListed {
  readonly plugin: string;
  readonly marketplace: string;
  readonly description: string;
  readonly version: string | null;
  readonly installed: readonly Scope[];
}

export interface IInstalled {
  readonly spec: string;
  readonly type: "bundle" | "engine";
  readonly source?: string;
  readonly entry?: string;
  readonly assetSha256?: string;
  readonly approvedCapabilities?: readonly string[];
  readonly scope: Scope;
  readonly version: string;
  readonly commit: string | null;
  readonly enabled: boolean;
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

  async run(args: readonly string[], cwd?: string): Promise<string> {
    return await this.git(args, cwd);
  }

  get stateDir(): string {
    return this.options.stateDir;
  }

  get scopes(): readonly Scope[] {
    return this.options.project === undefined || this.options.project === null ? [Scope.User] : [Scope.User, Scope.Project, Scope.Local];
  }

  constructor(private readonly options: IMarketplaceOptions) {
    this.git = options.git ?? runGit;
  }

  now(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  get cache(): string {
    return join(this.options.stateDir, "cache");
  }

  get fetcher(): FetchLike {
    return this.options.fetch ?? ((url, init) => fetch(url, init));
  }

  get engineCache(): string {
    return join(this.cache, "engine");
  }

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

  /** A copy of one installed engine record, for restoring it when replacement fails. */
  snapshotEngine(spec: string): InstalledFile["plugins"][string] | null {
    const state = this.installedIn(Scope.User);
    const held = state.plugins[spec];
    return held === undefined ? null : { ...held, approvedCapabilities: held.approvedCapabilities === undefined ? undefined : [...held.approvedCapabilities] };
  }

  /** Put a previously snapshotted engine record back, or remove it when there was none. */
  restoreEngine(spec: string, snapshot: InstalledFile["plugins"][string] | null): void {
    const state = this.installedIn(Scope.User);
    if (snapshot === null) {
      delete state.plugins[spec];
    } else {
      state.plugins[spec] = snapshot;
    }
    writeJson(this.statePath(Scope.User), state);
    this.changed();
  }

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
    return join(this.options.project, projectStateFolder(), scope === Scope.Project ? "plugins.json" : "plugins.local.json");
  }

  private installedIn(scope: Scope): InstalledFile {
    return readJson(this.statePath(scope), InstalledFile, { version: 1, plugins: {} });
  }

  private marketplaces(): MarketplacesFile {
    return readJson(this.marketplacesPath, MarketplacesFile, { version: 1, marketplaces: {} });
  }

  changed(): void {
    this.options.onChange?.();
  }

  allowed(id: string): void {
    const policy = this.options.policy;
    if (policy?.blockedSources?.some((pattern) => matches(pattern, id)) === true) {
      throw new MarketplaceError(MarketplaceErrorCode.SourceNotAllowed, `${id} is blocked by this deployment's policy`, { source: id });
    }
    if (policy?.allowedSources !== undefined && !policy.allowedSources.some((pattern) => matches(pattern, id))) {
      throw new MarketplaceError(MarketplaceErrorCode.SourceNotAllowed, `${id} is not a source this deployment's policy allows`, { source: id });
    }
  }


  async addMarketplace(source: string): Promise<{ readonly name: string; readonly plugins: number }> {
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
      await this.git(["clone", "--depth", "1", gitUrl, temp]);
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

  async updateMarketplace(name: string): Promise<{ readonly name: string; readonly plugins: number }> {
    const one = this.marketplace(name);
    if (one.kind === "git") {
      await this.git(["pull", "--ff-only"], one.location);
    }
    this.changed();
    return { name, plugins: this.readCatalogue(one.location).plugins.length };
  }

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
  private async materialize(entry: z.infer<typeof CatalogueSchema>["plugins"][number], root: string): Promise<{ dir: string; commit: string | null; sourceId: string }> {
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
        await this.git(["clone", ...(source.sha === undefined ? ["--depth", "1"] : []), ...(source.ref === undefined ? [] : ["--branch", source.ref]), url, clone]);
        if (source.sha !== undefined) {
          await this.git(["checkout", "--detach", source.sha], clone);
        }
        const commit = await this.git(["rev-parse", "HEAD"], clone);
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

  private async fetched(spec: string, trusted: boolean): Promise<{ key: string; version: string; commit: string | null; contents: IBundleContents; installPath: string; sourceId: string; temp: string }> {
    const { plugin, marketplace } = parseSpec(spec);
    const { plugin: entry, root } = this.entryOf(spec);
    const installation = (entry["policy"] as { installation?: unknown } | undefined)?.installation;
    if (installation !== undefined && installation !== "AVAILABLE") {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${spec} is ${String(installation)} in its catalogue's policy, not AVAILABLE`, { spec });
    }
    const { dir, commit, sourceId } = await this.materialize(entry, root);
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

  async inspect(spec: string): Promise<{ readonly spec: string; readonly source: string; readonly commit: string | null; readonly version: string; readonly contents: IBundleContents }> {
    const got = await this.fetched(spec, true);
    rmSync(got.temp, { recursive: true, force: true });
    return { spec, source: got.sourceId, commit: got.commit, version: got.version, contents: got.contents };
  }

  async install(spec: string, options: { readonly scope?: Scope; readonly trusted?: boolean } = {}): Promise<IInstallResult> {
    const scope = options.scope ?? Scope.User;
    this.installedIn(scope);
    const got = await this.fetched(spec, options.trusted === true);
    const state = this.installedIn(scope);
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

  async update(spec: string, options: { readonly scope?: Scope; readonly trusted?: boolean } = {}): Promise<IInstallResult> {
    const scope = options.scope ?? this.scopeOf(spec);
    if (this.installedIn(scope).plugins[spec] === undefined) {
      throw new MarketplaceError(MarketplaceErrorCode.NotFound, `${spec} is not installed in the ${scope} scope`, { spec, scope });
    }
    return await this.install(spec, { scope, ...(options.trusted === undefined ? {} : { trusted: options.trusted }) });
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

  listInstalled(): readonly IInstalled[] {
    return SCOPES_BY_PRECEDENCE.flatMap((scope) => {
      const state = this.safeInstalled(scope);
      return state === null ? [] : installedList(this.options.stateDir, scope, state);
    });
  }

  enabledBundles(): readonly string[] {
    return enabledBundleFolders(this.options.stateDir, this.options.project ?? null);
  }
}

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

export function enabledBundleFolders(stateDir: string, project: string | null): string[] {
  getMarketplaceBindings();
  const decided = new Map<string, IInstalled>();
  for (const scope of SCOPES_BY_PRECEDENCE) {
    let state: InstalledFile;
    try {
      const path = scope === Scope.User ? join(stateDir, "installed.json") : project === null ? null : join(project, projectStateFolder(), scope === Scope.Project ? "plugins.json" : "plugins.local.json");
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
