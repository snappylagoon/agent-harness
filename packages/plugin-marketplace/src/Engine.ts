import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";

import { MANIFEST_FILE, PluginCategory, parsePluginManifest } from "@agent-harness/kernel";
import type { PluginManifest } from "@agent-harness/kernel";

import { COMMUNITY_CATALOGUE_FILE, MarketplaceError, MarketplaceErrorCode, Scope, safeKey } from "./Store";
import type { IInstalled, MarketplaceStore } from "./Store";

/**
 * The engine installer (docs/MARKETPLACE.md, "Community plugins"): a community plugin is a GitHub repository whose release carries `plugin.json` and one prebuilt
 * JS file. This file fetches them through the store's `FetchLike`, checks them, caches them in `<stateDir>/cache/engine/<id>/<version>/` and records the install
 * state. It never mounts anything and never reads a trust level or a kind from `plugin.json`: the kernel derives both from where the row comes from.
 */

/** The spec the install state uses for a community plugin. */
export const COMMUNITY_MARKETPLACE = "community";
export const communitySpec = (id: string): string => `${id}@${COMMUNITY_MARKETPLACE}`;

export const EngineStatus = { Installed: "installed", NeedsApproval: "needs_approval", UpToDate: "up_to_date" } as const;
export type EngineStatus = (typeof EngineStatus)[keyof typeof EngineStatus];

const API = "https://api.github.com/repos";
const ENTRY_PATTERN = /^[A-Za-z0-9._-]+\.(?:js|mjs)$/;

/** What `inspect` reports: what the person reads before they approve. */
export interface IEngineInspected {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly version: string;
  /** `github:owner/repo`. */
  readonly repo: string;
  readonly capabilities: readonly string[];
  readonly entry: string;
  /** The sha256 (hex) of the entry file. */
  readonly sha256: string;
  readonly files: readonly string[];
}

/** Why an install or an update waits for the person. */
export interface IEngineChange {
  /** True for an update whose entry file is not the one that was approved. */
  readonly hashChanged: boolean;
  /** True for an update whose capability set is not the one that was approved. */
  readonly capabilitiesChanged: boolean;
}

export type EngineOutcome =
  | { readonly status: typeof EngineStatus.Installed; readonly inspected: IEngineInspected; readonly installPath: string; readonly entry: string }
  | { readonly status: typeof EngineStatus.NeedsApproval; readonly inspected: IEngineInspected; readonly change: IEngineChange }
  | { readonly status: typeof EngineStatus.UpToDate; readonly inspected: IEngineInspected };

export interface IEngineInstallOptions {
  /** A tag; left out, the latest release. */
  readonly version?: string;
  /** The person approved what `inspect` showed. Without it the answer is `needs_approval`. */
  readonly trusted?: boolean;
  /** The sha256 the person saw in `inspect`: a download that differs is refused. */
  readonly expectedSha256?: string;
  /** The id the catalogue lists: a manifest with another id is refused. */
  readonly expectedId?: string;
}

/** The engine installer as the host uses it: a fake can stand in for it in a test. */
export interface IEngineInstaller {
  inspect(repo: string, version?: string, expectedId?: string): Promise<IEngineInspected>;
  install(repo: string, options?: IEngineInstallOptions): Promise<EngineOutcome>;
  /** The newest release of an installed plugin, and whether it differs from what is installed. */
  checkUpdate(id: string): Promise<{ readonly inspected: IEngineInspected; readonly updateAvailable: boolean }>;
  update(id: string, options?: { readonly trusted?: boolean }): Promise<EngineOutcome>;
  uninstall(id: string): void;
  listEngine(): readonly IInstalled[];
  catalogue(source: string): readonly ICommunityEntry[];
}

// ── the community catalogue ─────────────────────────────────────────────────────────────────────────────────────────

export interface ICommunityEntry {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly description: string;
  /** `github:owner/repo`. */
  readonly repo: string;
  readonly category: PluginCategory;
}

const RepoText = z
  .string()
  .regex(/^(?:github:)?[\w.-]+\/[\w.-]+$/)
  .transform((text) => (text.startsWith("github:") ? text : `github:${text}`));

const CommunityEntry = z.object({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "a lowercase id of words joined by hyphens"),
  title: z.string().min(1),
  author: z.string().default(""),
  description: z.string().default(""),
  repo: RepoText,
  category: z.enum(Object.values(PluginCategory) as [PluginCategory, ...PluginCategory[]]).default(PluginCategory.Other),
});

const CommunityCatalogue = z.union([z.array(CommunityEntry), z.object({ plugins: z.array(CommunityEntry) })]);

/** Parse the text of `community-plugins.json`: a list of entries, or `{ "plugins": [...] }`. Duplicate ids are refused. */
export function parseCommunityCatalogue(text: string): readonly ICommunityEntry[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${COMMUNITY_CATALOGUE_FILE} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const made = CommunityCatalogue.safeParse(json);
  if (!made.success) {
    throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${COMMUNITY_CATALOGUE_FILE}: ${made.error.issues.map((issue) => `${issue.path.join(".") || "catalogue"}: ${issue.message}`).join("; ")}`);
  }
  const entries = Array.isArray(made.data) ? made.data : made.data.plugins;
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${COMMUNITY_CATALOGUE_FILE} lists "${entry.id}" twice`, { id: entry.id });
    }
    seen.add(entry.id);
  }
  return entries;
}

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const sameSet = (left: readonly string[], right: readonly string[]): boolean => left.length === right.length && [...left].sort().join("\n") === [...right].sort().join("\n");

const manifestInvalid = (message: string, details: Record<string, unknown> = {}): MarketplaceError => new MarketplaceError(MarketplaceErrorCode.ManifestInvalid, message, details);

/** `github:owner/repo` or `owner/repo` to `owner/repo`. */
function slugOf(repo: string): string {
  const slug = repo.replace(/^github:/, "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(slug)) {
    throw new MarketplaceError(MarketplaceErrorCode.Invalid, `"${repo}" is not github:owner/repo`);
  }
  return slug;
}

interface IReleaseAsset {
  readonly name: string;
  readonly url: string;
}

interface IFetchedRelease {
  readonly inspected: IEngineInspected;
  readonly manifestBytes: Uint8Array;
  readonly entryBytes: Uint8Array;
}

export class EngineInstaller implements IEngineInstaller {
  constructor(private readonly store: MarketplaceStore) {}

  private async get(url: string): Promise<{ readonly status: number; readonly ok: boolean; readonly response: Awaited<ReturnType<MarketplaceStore["fetcher"]>> }> {
    try {
      const response = await this.store.fetcher(url, { headers: { accept: "application/vnd.github+json", "user-agent": "agent-harness" } });
      return { status: response.status, ok: response.ok, response };
    } catch (error) {
      throw new MarketplaceError(MarketplaceErrorCode.ReleaseFailed, `${url} cannot be fetched: ${error instanceof Error ? error.message : String(error)}`, { url });
    }
  }

  private failed(url: string, status: number): MarketplaceError {
    if (status === 403 || status === 429) {
      return new MarketplaceError(MarketplaceErrorCode.ReleaseFailed, `GitHub refused ${url} (HTTP ${status}): the rate limit is 60 requests an hour without a token. Try again later.`, { url, status, rateLimited: true });
    }
    return new MarketplaceError(MarketplaceErrorCode.ReleaseFailed, `${url} answered HTTP ${status}`, { url, status });
  }

  private async bytes(url: string): Promise<Uint8Array> {
    const got = await this.get(url);
    if (!got.ok) {
      throw this.failed(url, got.status);
    }
    return new Uint8Array(await got.response.arrayBuffer());
  }

  private async release(slug: string, version?: string): Promise<{ readonly tag: string; readonly assets: readonly IReleaseAsset[] }> {
    const url = `${API}/${slug}/releases/${version === undefined ? "latest" : `tags/${encodeURIComponent(version)}`}`;
    const got = await this.get(url);
    if (!got.ok) {
      throw this.failed(url, got.status);
    }
    const json = (await got.response.json()) as { tag_name?: unknown; assets?: unknown };
    if (typeof json.tag_name !== "string" || !Array.isArray(json.assets)) {
      throw new MarketplaceError(MarketplaceErrorCode.ReleaseFailed, `${url} did not answer with a release`, { url });
    }
    const assets = (json.assets as { name?: unknown; browser_download_url?: unknown }[])
      .filter((asset) => typeof asset.name === "string" && typeof asset.browser_download_url === "string")
      .map((asset) => ({ name: asset.name as string, url: asset.browser_download_url as string }));
    return { tag: json.tag_name, assets };
  }

  private async fetchRelease(repo: string, version?: string, expectedId?: string): Promise<IFetchedRelease> {
    const slug = slugOf(repo);
    this.store.allowed(`github:${slug}`);
    const release = await this.release(slug, version);
    const named = (name: string): IReleaseAsset | undefined => release.assets.find((asset) => asset.name === name);
    if (named("package.json") !== undefined) {
      throw manifestInvalid("the release has a package.json: a community plugin is one prebuilt JS file", { repo });
    }
    const manifestAsset = named(MANIFEST_FILE);
    if (manifestAsset === undefined) {
      throw manifestInvalid(`the release ${release.tag} of ${slug} has no ${MANIFEST_FILE}`, { repo });
    }
    const manifestBytes = await this.bytes(manifestAsset.url);
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(manifestBytes));
    } catch (error) {
      throw manifestInvalid(`${MANIFEST_FILE} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, { repo });
    }
    const parsed = parsePluginManifest(raw);
    if (!parsed.ok) {
      throw manifestInvalid(`${MANIFEST_FILE} is invalid: ${parsed.errors.map((one) => `${one.path || "manifest"}: ${one.message}`).join("; ")}`, { repo });
    }
    const manifest: PluginManifest = parsed.manifest;
    if (expectedId !== undefined && manifest.id !== expectedId) {
      throw manifestInvalid(`the catalogue lists "${expectedId}", but ${MANIFEST_FILE} says "${manifest.id}"`, { repo, id: manifest.id, expectedId });
    }
    if (manifest.repo !== undefined && manifest.repo !== `github:${slug}`) {
      throw manifestInvalid(`${MANIFEST_FILE} names ${manifest.repo}, but the plugin comes from github:${slug}`, { repo });
    }
    if (manifest.entry === undefined || !ENTRY_PATTERN.test(manifest.entry)) {
      throw manifestInvalid(`the entry must be one .js or .mjs file name, not "${manifest.entry ?? ""}"`, { repo });
    }
    const entryAsset = named(manifest.entry);
    if (entryAsset === undefined) {
      throw manifestInvalid(`the release ${release.tag} has no asset named ${manifest.entry}`, { repo });
    }
    const entryBytes = await this.bytes(entryAsset.url);
    return {
      manifestBytes,
      entryBytes,
      inspected: {
        id: manifest.id,
        title: manifest.title,
        description: manifest.description,
        version: manifest.version,
        repo: `github:${slug}`,
        capabilities: manifest.capabilities,
        entry: manifest.entry,
        sha256: sha256Of(entryBytes),
        files: [MANIFEST_FILE, manifest.entry],
      },
    };
  }

  async inspect(repo: string, version?: string, expectedId?: string): Promise<IEngineInspected> {
    return (await this.fetchRelease(repo, version, expectedId)).inspected;
  }

  private installedOf(id: string): IInstalled | undefined {
    return this.store.listEngine().find((one) => one.spec === communitySpec(id));
  }

  async install(repo: string, options: IEngineInstallOptions = {}): Promise<EngineOutcome> {
    const fetched = await this.fetchRelease(repo, options.version, options.expectedId);
    const { inspected } = fetched;
    if (options.expectedSha256 !== undefined && options.expectedSha256 !== inspected.sha256) {
      throw new MarketplaceError(MarketplaceErrorCode.HashMismatch, `${inspected.id} ${inspected.version}: the entry file is ${inspected.sha256}, not the pinned ${options.expectedSha256}`, {
        id: inspected.id,
        expected: options.expectedSha256,
        actual: inspected.sha256,
      });
    }
    const before = this.installedOf(inspected.id);
    if (before !== undefined && before.version === inspected.version && before.assetSha256 === inspected.sha256 && sameSet(before.approvedCapabilities ?? [], inspected.capabilities) && before.present) {
      return { status: EngineStatus.UpToDate, inspected };
    }
    const change: IEngineChange = {
      hashChanged: before !== undefined && before.assetSha256 !== inspected.sha256,
      capabilitiesChanged: before !== undefined && !sameSet(before.approvedCapabilities ?? [], inspected.capabilities),
    };
    if (options.trusted !== true) {
      return { status: EngineStatus.NeedsApproval, inspected, change };
    }
    const folder = join(this.store.engineCache, safeKey(inspected.id), safeKey(inspected.version));
    const staging = `${folder}.tmp-${process.pid}`;
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    try {
      writeFileSync(join(staging, MANIFEST_FILE), fetched.manifestBytes);
      writeFileSync(join(staging, inspected.entry), fetched.entryBytes);
      rmSync(folder, { recursive: true, force: true });
      renameSync(staging, folder);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
    const entry = join(folder, inspected.entry);
    this.store.recordEngine(communitySpec(inspected.id), {
      version: inspected.version,
      source: inspected.repo,
      entry,
      assetSha256: inspected.sha256,
      approvedCapabilities: inspected.capabilities,
    });
    this.collectOld(inspected.id, safeKey(inspected.version));
    return { status: EngineStatus.Installed, inspected, installPath: folder, entry };
  }

  /** Delete the cached versions of `id` other than `keep`. */
  private collectOld(id: string, keep: string): void {
    const root = join(this.store.engineCache, safeKey(id));
    if (!existsSync(root)) {
      return;
    }
    for (const name of readdirSync(root)) {
      if (name !== keep && statSync(join(root, name)).isDirectory()) {
        rmSync(join(root, name), { recursive: true, force: true });
      }
    }
  }

  private requireInstalled(id: string): IInstalled {
    const held = this.installedOf(id);
    if (held === undefined) {
      throw new MarketplaceError(MarketplaceErrorCode.NotFound, `${id} is not installed`, { id });
    }
    return held;
  }

  async checkUpdate(id: string): Promise<{ readonly inspected: IEngineInspected; readonly updateAvailable: boolean }> {
    const held = this.requireInstalled(id);
    const inspected = await this.inspect(this.repoOf(held), undefined, id);
    const updateAvailable = inspected.version !== held.version || inspected.sha256 !== held.assetSha256 || !sameSet(inspected.capabilities, held.approvedCapabilities ?? []);
    return { inspected, updateAvailable };
  }

  private repoOf(held: IInstalled): string {
    if (held.source === undefined) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${held.spec} has no source`);
    }
    return held.source;
  }

  /** Move an installed plugin to its newest release. A changed entry file or capability set needs approval again. */
  async update(id: string, options: { readonly trusted?: boolean } = {}): Promise<EngineOutcome> {
    const held = this.requireInstalled(id);
    return this.install(this.repoOf(held), { expectedId: id, ...(options.trusted === undefined ? {} : { trusted: options.trusted }) });
  }

  uninstall(id: string): void {
    this.requireInstalled(id);
    this.store.uninstall(communitySpec(id), Scope.User);
    rmSync(join(this.store.engineCache, safeKey(id)), { recursive: true, force: true });
  }

  listEngine(): readonly IInstalled[] {
    return this.store.listEngine();
  }

  /** Read `community-plugins.json` of a catalogue repository: a folder, `owner/repo` on GitHub, or a git URL (cloned shallow into a temp folder). */
  catalogue(source: string): readonly ICommunityEntry[] {
    const local = resolve(source);
    if (existsSync(local) && statSync(local).isDirectory()) {
      return this.readCatalogue(local);
    }
    let url: string;
    let id: string;
    if (/^[\w.-]+\/[\w.-]+$/.test(source)) {
      url = `https://github.com/${source}.git`;
      id = `github:${source}`;
    } else if (/^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/.test(source)) {
      url = source;
      id = `url:${source}`;
    } else {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `"${source}" is not a folder, owner/repo or a git URL`);
    }
    this.store.allowed(id);
    const temp = this.store.tempDir();
    try {
      this.store.run(["clone", "--depth", "1", url, temp]);
      return this.readCatalogue(temp);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }

  private readCatalogue(folder: string): readonly ICommunityEntry[] {
    const file = join(folder, COMMUNITY_CATALOGUE_FILE);
    if (!existsSync(file)) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${folder} has no ${COMMUNITY_CATALOGUE_FILE}: this is not a community catalogue`);
    }
    return parseCommunityCatalogue(readFileSync(file, "utf8"));
  }
}
