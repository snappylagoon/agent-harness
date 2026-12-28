import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

import type { PluginCategory } from "@agent-harness/plugin-sdk";
import { getMarketplaceBindings } from "./HostBindings";
import { parsePluginManifest } from "./HostBindings";
import type { PluginManifest } from "@agent-harness/plugin-sdk";

import { COMMUNITY_CATALOGUE_FILE, MarketplaceError, MarketplaceErrorCode, Scope, safeKey } from "./Store";
import type { IInstalled, MarketplaceStore } from "./Store";


export const COMMUNITY_MARKETPLACE = "community";
export const communitySpec = (id: string): string => `${id}@${COMMUNITY_MARKETPLACE}`;

export const EngineStatus = { Installed: "installed", NeedsApproval: "needs_approval", UpToDate: "up_to_date" } as const;
export type EngineStatus = (typeof EngineStatus)[keyof typeof EngineStatus];

const API = "https://api.github.com/repos";
const ENTRY_PATTERN = /^[A-Za-z0-9._-]+\.(?:js|mjs)$/;

export interface IEngineInspected {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly version: string;
  readonly repo: string;
  readonly capabilities: readonly string[];
  readonly entry: string;
  readonly sha256: string;
  readonly files: readonly string[];
  /** The manifest's declared minimum host version, when present. */
  readonly minHostVersion?: string;
}

export interface IEngineChange {
  readonly hashChanged: boolean;
  readonly capabilitiesChanged: boolean;
}

export type EngineOutcome =
  | {
      readonly status: typeof EngineStatus.Installed;
      readonly inspected: IEngineInspected;
      readonly installPath: string;
      readonly entry: string;
      /** Restores the prior install (cache, record, enabled and entry) if the caller cannot activate the replacement. */
      readonly rollback?: () => void;
    }
  | { readonly status: typeof EngineStatus.NeedsApproval; readonly inspected: IEngineInspected; readonly change: IEngineChange }
  | { readonly status: typeof EngineStatus.UpToDate; readonly inspected: IEngineInspected };

export interface IEngineInstallOptions {
  readonly version?: string;
  readonly trusted?: boolean;
  readonly expectedSha256?: string;
  readonly expectedId?: string;
  /** Host version used to enforce min_host_version before anything is activated. */
  readonly hostVersion?: string;
}

export interface IEngineInstaller {
  inspect(repo: string, version?: string, expectedId?: string): Promise<IEngineInspected>;
  install(repo: string, options?: IEngineInstallOptions): Promise<EngineOutcome>;
  checkUpdate(id: string): Promise<{ readonly inspected: IEngineInspected; readonly updateAvailable: boolean }>;
  update(id: string, options?: { readonly trusted?: boolean; readonly hostVersion?: string }): Promise<EngineOutcome>;
  /** Discard the previous version folders kept for rollback after activation succeeded. */
  commit(id: string): void;
  uninstall(id: string): void;
  listEngine(): readonly IInstalled[];
  catalogue(source: string): Promise<readonly ICommunityEntry[]>;
}


export interface ICommunityEntry {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly description: string;
  readonly repo: string;
  readonly category: PluginCategory;
}

const RepoText = z
  .string()
  .regex(/^(?:github:)?[\w.-]+\/[\w.-]+$/)
  .transform((text) => (text.startsWith("github:") ? text : `github:${text}`));

function communityCatalogue() {
  const { PluginCategory } = getMarketplaceBindings();
  const CommunityEntry = z.object({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "a lowercase id of words joined by hyphens"),
  title: z.string().min(1),
  author: z.string().default(""),
  description: z.string().default(""),
  repo: RepoText,
  category: z.enum(Object.values(PluginCategory) as [PluginCategory, ...PluginCategory[]]).default(PluginCategory.Other),
});

  return z.union([z.array(CommunityEntry), z.object({ plugins: z.array(CommunityEntry) })]);
}

export function parseCommunityCatalogue(text: string): readonly ICommunityEntry[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${COMMUNITY_CATALOGUE_FILE} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const made = communityCatalogue().safeParse(json);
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


const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const sameSet = (left: readonly string[], right: readonly string[]): boolean => left.length === right.length && [...left].sort().join("\n") === [...right].sort().join("\n");

const manifestInvalid = (message: string, details: Record<string, unknown> = {}): MarketplaceError => new MarketplaceError(MarketplaceErrorCode.ManifestInvalid, message, details);

function slugOf(repo: string): string {
  const slug = repo.replace(/^github:/, "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(slug)) {
    throw new MarketplaceError(MarketplaceErrorCode.Invalid, `"${repo}" is not github:owner/repo`);
  }
  return slug;
}

/** Semver triple comparison matching the kernel's public host-version contract (major.minor[.patch]). */
function versionTriple(text: string): readonly [number, number, number] | null {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(text);
  if (match === null) {
    return null;
  }
  const parts: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function hostVersionAtLeast(hostVersion: string, minimum: string): boolean {
  const host = versionTriple(hostVersion);
  const min = versionTriple(minimum);
  if (host === null || min === null) {
    return false;
  }
  for (let index = 0; index < 3; index++) {
    const delta = (host[index] ?? 0) - (min[index] ?? 0);
    if (delta !== 0) {
      return delta > 0;
    }
  }
  return true;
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
    const { MANIFEST_FILE } = getMarketplaceBindings();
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
        ...(manifest.minHostVersion === undefined ? {} : { minHostVersion: manifest.minHostVersion }),
      },
    };
  }

  async inspect(repo: string, version?: string, expectedId?: string): Promise<IEngineInspected> {
    return (await this.fetchRelease(repo, version, expectedId)).inspected;
  }

  private installedOf(id: string): IInstalled | undefined {
    return this.store.listEngine().find((one) => one.spec === communitySpec(id));
  }

  /** Refuse an artifact that declares a host requirement this host cannot meet. */
  private hostCompatible(hostVersion: string | undefined, inspected: IEngineInspected): void {
    if (inspected.minHostVersion === undefined) {
      return;
    }
    if (hostVersion === undefined || hostVersion.length === 0) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${inspected.id} ${inspected.version} needs host ${inspected.minHostVersion} or newer, but the host version is unknown`, {
        id: inspected.id,
        minHostVersion: inspected.minHostVersion,
      });
    }
    if (!hostVersionAtLeast(hostVersion, inspected.minHostVersion)) {
      throw new MarketplaceError(MarketplaceErrorCode.Invalid, `${inspected.id} ${inspected.version} needs host ${inspected.minHostVersion} or newer, but the host is ${hostVersion}`, {
        id: inspected.id,
        hostVersion,
        minHostVersion: inspected.minHostVersion,
      });
    }
  }

  private recordOf(inspected: IEngineInspected, entry: string, enabled: boolean | undefined): Parameters<MarketplaceStore["recordEngine"]>[1] {
    return {
      version: inspected.version,
      source: inspected.repo,
      entry,
      assetSha256: inspected.sha256,
      approvedCapabilities: inspected.capabilities,
      ...(enabled === undefined ? {} : { enabled }),
    };
  }

  async install(repo: string, options: IEngineInstallOptions = {}): Promise<EngineOutcome> {
    const { MANIFEST_FILE } = getMarketplaceBindings();
    const fetched = await this.fetchRelease(repo, options.version, options.expectedId);
    const { inspected } = fetched;
    this.hostCompatible(options.hostVersion, inspected);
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
    const snapshot = before === undefined ? null : this.store.snapshotEngine(communitySpec(inspected.id));
    const previousFolder = before?.installPath;
    const sameFolder = previousFolder === folder;
    // A same-path replacement (same version rebuilt with a new hash) must keep the old bytes aside until activated.
    const held = sameFolder && existsSync(folder) ? mkdtempSync(join(dirname(folder), "backup-")) : undefined;
    const heldPath = held === undefined ? undefined : join(held, "previous");
    const discardHeld = (): void => {
      if (held !== undefined) {
        rmSync(held, { recursive: true, force: true });
      }
    };
    const restore = (): void => {
      if (sameFolder) {
        rmSync(folder, { recursive: true, force: true });
        if (heldPath !== undefined && existsSync(heldPath)) {
          mkdirSync(resolve(folder, ".."), { recursive: true });
          renameSync(heldPath, folder);
        }
        discardHeld();
      } else if (before !== undefined) {
        // Different version: remove the replacement's folder, keeping the previous version's cache untouched.
        rmSync(folder, { recursive: true, force: true });
      }
      if (snapshot !== null) {
        this.store.restoreEngine(communitySpec(inspected.id), snapshot);
      }
    };
    try {
      writeFileSync(join(staging, MANIFEST_FILE), fetched.manifestBytes);
      writeFileSync(join(staging, inspected.entry), fetched.entryBytes);
      if (sameFolder && heldPath !== undefined) {
        renameSync(folder, heldPath);
      }
      rmSync(folder, { recursive: true, force: true });
      mkdirSync(resolve(folder, ".."), { recursive: true });
      renameSync(staging, folder);
      const entry = join(folder, inspected.entry);
      this.store.recordEngine(communitySpec(inspected.id), this.recordOf(inspected, entry, before?.enabled));
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      restore();
      throw error;
    }
    const rollback = before === undefined
      ? undefined
      : (): void => {
          restore();
        };
    return {
      status: EngineStatus.Installed,
      inspected,
      installPath: folder,
      entry: join(folder, inspected.entry),
      ...(rollback === undefined ? {} : { rollback: () => rollback() }),
    };
  }

  /** Remove the previous version folders once a replacement is confirmed active (they were kept for rollback). */
  commit(id: string): void {
    const root = join(this.store.engineCache, safeKey(id));
    if (!existsSync(root)) {
      return;
    }
    const held = this.installedOf(id);
    const keep = held === undefined ? undefined : safeKey(held.version);
    for (const name of readdirSync(root)) {
      if (name === keep) {
        continue;
      }
      if (name.startsWith("backup-") || statSync(join(root, name)).isDirectory()) {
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

  async update(id: string, options: { readonly trusted?: boolean; readonly hostVersion?: string } = {}): Promise<EngineOutcome> {
    const held = this.requireInstalled(id);
    return this.install(this.repoOf(held), { expectedId: id, ...(options.trusted === undefined ? {} : { trusted: options.trusted }), ...(options.hostVersion === undefined ? {} : { hostVersion: options.hostVersion }) });
  }

  uninstall(id: string): void {
    this.requireInstalled(id);
    this.store.uninstall(communitySpec(id), Scope.User);
    rmSync(join(this.store.engineCache, safeKey(id)), { recursive: true, force: true });
  }

  listEngine(): readonly IInstalled[] {
    return this.store.listEngine();
  }

  async catalogue(source: string): Promise<readonly ICommunityEntry[]> {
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
      await this.store.run(["clone", "--depth", "1", url, temp]);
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
