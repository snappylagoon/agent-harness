import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Count, Timestamp } from "../wire/Primitives";

// The marketplace and the skill imports as the desktop app's Skills tab uses them (docs/MARKETPLACE.md, "The app"). Everything the `/plugin:*` commands do,
// with structured answers. All of it is tenant administration (`config:admin`): what is installed is instructions a model follows and scripts it may run.

const str = z.string();
const none = z.strictObject({});

/** What an entry is: a marketplace (a catalogue of plugins), a plugin (`plugin@marketplace`), or a skill repository (a tree of `SKILL.md` folders). */
const Kind = z.enum(["marketplace", "plugin", "skills"]).meta({ description: "marketplace, plugin (`plugin@marketplace`) or skills (a repository that is a tree of SKILL.md folders)" });
const InspectKind = z.enum(["plugin", "skills"]);
const InstallScope = z.enum(["user", "project", "local"]);

const Contents = z.object({
  name: str,
  version: str.nullable(),
  skills: Count,
  commands: Count,
  scripts: z.array(str).meta({ description: "Files that are code, or sit in scripts/ or bin/: what a skill could be told to run (at most 50)" }),
  hooks: z.boolean(),
  mcp: z.boolean(),
  apps: z.boolean(),
  agents: z.array(z.object({ name: str, description: str, skills: z.array(str), mcp: z.array(str), instructions: str.meta({ description: "The start of its instructions, for the person to read before trusting it" }) })).meta({ description: "The agents it ships (`agents/*.agent.yaml`): they load as `bundle:name`, read-only" }),
});

const MarketplaceListed = z.object({ name: str, source: str, kind: z.enum(["directory", "git"]), plugins: Count });
const PluginListed = z.object({ plugin: str, marketplace: str, description: str, version: str.nullable(), installed: z.array(InstallScope) });
const Installed = z.object({ spec: str, scope: InstallScope, version: str, commit: str.nullable(), enabled: z.boolean(), install_path: str, present: z.boolean() });
const ImportListed = z.object({ name: str, source: str, id: str, commit: str.nullable(), added_at: Timestamp, skills: Count });

const MarketplaceState = z.object({
  marketplaces: z.array(MarketplaceListed),
  plugins: z.array(PluginListed),
  installed: z.array(Installed),
  imports: z.array(ImportListed),
  scopes: z.array(InstallScope).meta({ description: "The scopes an install may use here: user, and project and local when the host has a project" }),
});

const Inspected = z.object({
  kind: InspectKind,
  ref: str,
  name: str,
  version: str.nullable(),
  source: str.meta({ description: "`github:owner/repo`, `url:<url>` or `path:<folder>`: what the deployment's policy matches" }),
  commit: str.nullable(),
  contents: Contents,
  skill_names: z.array(str).meta({ description: "The skill folders a skill repository holds (at most 50); empty for a plugin" }),
});

const Done = z.object({
  kind: Kind,
  ref: str,
  name: str.meta({ description: "What it is called now: the marketplace's own name, the plugin spec, or the import's name" }),
  message: str,
  changed: z.boolean().meta({ description: "False when nothing changed (the same version was already there)" }),
});

const scope = InstallScope.optional().meta({ description: "user (default), project or local; project and local need a host with a project" });
const trusted = z.boolean().default(false).meta({ description: "The person read what it ships and trusts it; without it a plugin or skill repository is refused with `marketplace_needs_trust`" });
const ref = str.min(1).meta({ description: "A source (a folder, `owner/repo` or a git URL), a plugin as `plugin@marketplace`, or the name of what is already added" });

/** Every code a marketplace method may answer: `MarketplaceError` of the plugin, spelled for the wire. */
const errors = [
  "marketplace_not_configured",
  "marketplace_not_found",
  "marketplace_needs_trust",
  "marketplace_invalid",
  "marketplace_source_not_allowed",
  "marketplace_pin_mismatch",
  "marketplace_unsupported_source",
  "marketplace_git_failed",
  "marketplace_already",
  "marketplace_in_use",
] as const;

// ── community plugins (docs/PLUGINS.md, "Community plugins") ─────────────────────────────────────────────────────────────

const CommunityStateName = z.enum(["available", "downloading", "awaiting_approval", "installed_disabled", "enabled", "update_available", "removing", "failed"]).meta({ description: "Where the plugin is in its life in the app; `actions` lists what the state allows" });
const CommunityGateName = z.enum(["restricted", "allowed"]).meta({ description: "`restricted` (the default): no community plugin mounts, and install, enable and update are refused with `community_restricted`. `allowed`: they work" });
const CommunityId = str.min(1).meta({ description: "The plugin id as the community catalogue lists it" });
const CommunityAction = z.array(str).meta({ description: "The buttons the state allows: install, approve, decline, enable, disable, update, remove, retry" });

const CommunityEntry = z.object({
  id: str,
  title: str,
  author: str,
  description: str,
  repo: str.meta({ description: "`github:owner/repo`" }),
  category: str,
  installed: z.boolean(),
  update_available: z.boolean(),
  version: str.nullable().meta({ description: "The installed version, or null" }),
  enabled: z.boolean(),
  state: CommunityStateName,
  actions: CommunityAction,
});

const CommunityInspected = z.object({
  id: str,
  title: str,
  description: str,
  version: str,
  repo: str,
  capabilities: z.array(str).meta({ description: "What the plugin asks for. Nothing is granted until the person approves it (`plugins.grants.approve`)" }),
  entry: str,
  sha256: str.meta({ description: "The sha256 (hex) of the prebuilt JS file" }),
  files: z.array(str),
  state: CommunityStateName,
});

const NeedsTrust = z.object({
  version: str,
  repo: str,
  sha256: str,
  capabilities: z.array(str),
  hash_changed: z.boolean().meta({ description: "An update whose JS file is not the one that was approved" }),
  capabilities_changed: z.boolean().meta({ description: "An update whose capability set is not the one that was approved" }),
});

const CommunityDone = z.object({
  id: str,
  state: CommunityStateName,
  actions: CommunityAction,
  changed: z.boolean().meta({ description: "False when the call was ignored (a stale call, or an answer that asks for approval)" }),
  message: str,
  needs_trust: NeedsTrust.nullable().meta({ description: "Set when the call needs `trusted: true`: this is what the person approves" }),
});

const communityErrors = [...errors, "marketplace_release_failed", "marketplace_hash_mismatch", "marketplace_manifest_invalid", "community_restricted", "invalid_input"] as const;
const communityTrusted = z.boolean().default(false).meta({ description: "The person read the capabilities, the version, the repo and the hash, and approves them; without it the answer carries `needs_trust`" });

export const marketplace = methodsOf([
  defineMethod({
    method: "plugins.catalogue.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/plugins/catalogue`, status: 200 },
    summary: "The community plugin catalogue: each entry with whether it is installed, whether an update is known, its state and the buttons that state allows. Read only: it works while the gate is restricted",
    params: z.strictObject({ query: str.optional().meta({ description: "Keeps the entries whose id, title, author, description or category contains this text" }) }),
    result: z.object({ gate: CommunityGateName, items: z.array(CommunityEntry) }),
    errors: ["marketplace_not_configured", "marketplace_invalid", "marketplace_git_failed", "marketplace_source_not_allowed"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "marketplace.community.inspect",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/community/inspect`, status: 200, safe: true },
    summary: "What a community plugin release brings (version, repo, capabilities, JS file hash), without installing it",
    params: z.strictObject({ id: CommunityId, version: str.optional().meta({ description: "A release tag; left out, the latest release" }) }),
    result: CommunityInspected,
    errors: communityErrors,
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "marketplace.community.install",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/community/install`, status: 200 },
    summary: "Install a community plugin. Without `trusted` the answer carries `needs_trust` and nothing is kept. With it the files are kept and the plugin is off until `marketplace.set_enabled`. Refused with `community_restricted` while the gate is restricted",
    params: z.strictObject({ id: CommunityId, version: str.optional(), sha256: str.optional().meta({ description: "The hash the person approved (from `needs_trust`): a download with another hash is refused with `marketplace_hash_mismatch`" }), trusted: communityTrusted }),
    result: CommunityDone,
    errors: communityErrors,
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "marketplace.community.add_url",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/community/add-url`, status: 200 },
    summary: "Install a community plugin from a GitHub repository that the catalogue does not list. The id comes from the release `plugin.json`. Same approval flow as `marketplace.community.install`: without `trusted` the answer carries `needs_trust`; with it the files are kept and the plugin is off. There is no catalogue review. Refused with `community_restricted` while the gate is restricted",
    params: z.strictObject({
      url: str.min(1).meta({ description: "`https://github.com/owner/repo`, `github:owner/repo` or `owner/repo`. Another host is refused with `invalid_input`" }),
      version: str.optional().meta({ description: "A release tag; left out, the latest release" }),
      sha256: str.optional().meta({ description: "The hash the person approved (from `needs_trust`): a download with another hash is refused with `marketplace_hash_mismatch`" }),
      trusted: communityTrusted,
    }),
    result: CommunityDone,
    errors: [...communityErrors, "marketplace_not_found"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "marketplace.community.update_check",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/community/update-check`, status: 200, safe: true },
    summary: "Look at the newest release of an installed community plugin. A new version, JS file or capability set makes its state update_available",
    params: z.strictObject({ id: CommunityId }),
    result: CommunityDone.extend({ latest: z.object({ version: str, sha256: str, capabilities: z.array(str) }).nullable() }),
    errors: communityErrors,
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "marketplace.community.update",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/community/update`, status: 200 },
    summary: "Move an installed community plugin to its newest release. A new version needs `trusted`; a new JS file hash or capability set needs a new approval (`needs_trust` says which). An enabled plugin is mounted again",
    params: z.strictObject({ id: CommunityId, trusted: communityTrusted }),
    result: CommunityDone,
    errors: communityErrors,
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "marketplace.community.uninstall",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/community/uninstall`, status: 200 },
    summary: "Unmount a community plugin and delete its files and install record. Allowed while the gate is restricted",
    params: z.strictObject({ id: CommunityId }),
    result: CommunityDone,
    errors: communityErrors,
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "plugins.community_gate.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/plugins/community-gate`, status: 200 },
    summary: "The community gate: restricted (the default) or allowed",
    params: none,
    result: z.object({ gate: CommunityGateName }),
    errors: [],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "plugins.community_gate.set",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/plugins/community-gate`, status: 200 },
    summary: "Set the community gate and record it in the audit trail. Restricted unmounts the community plugins now. Allowed mounts the enabled ones (safe mode and the global kill still win)",
    params: z.strictObject({ gate: CommunityGateName }),
    result: z.object({ gate: CommunityGateName }),
    errors: ["invalid_input"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "marketplace.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/marketplace`, status: 200 },
    summary: "The marketplaces added, the plugins they list, what is installed (every scope), the skill repositories imported, and the scopes an install may use",
    params: none,
    result: MarketplaceState,
    errors: ["marketplace_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "marketplace.inspect",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/inspect`, status: 200, safe: true },
    summary: "What a plugin or a skill repository would bring in (its source, commit, skills, scripts, and what it ships that is not loaded), without bringing it in",
    params: z.strictObject({ kind: InspectKind, ref }),
    result: Inspected,
    errors,
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "marketplace.add",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/add`, status: 200 },
    summary: "Add a marketplace, install a plugin, or import a skill repository (the last two need `trusted`)",
    params: z.strictObject({ kind: Kind, ref, scope, trusted }),
    result: Done,
    errors,
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "marketplace.update",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/update`, status: 200 },
    summary: "Fetch again: a git marketplace, an installed plugin (a source pinned with `sha` stays), or an imported skill repository (the last two need `trusted`)",
    params: z.strictObject({ kind: Kind, ref, scope, trusted }),
    result: Done,
    errors,
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "marketplace.remove",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/remove`, status: 200 },
    summary: "Remove a marketplace (refused while something installed came from it), uninstall a plugin, or delete an imported skill repository",
    params: z.strictObject({ kind: Kind, ref, scope }),
    result: Done,
    errors,
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "marketplace.set_enabled",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/enabled`, status: 200 },
    summary: "Turn an installed plugin on or off in a scope (an imported skill repository is on until it is removed)",
    params: z.strictObject({ ref: ref.meta({ description: "`plugin@marketplace`" }), enabled: z.boolean(), scope }),
    result: Done,
    errors,
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "marketplace.upload",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/marketplace/upload`, status: 200, body: "raw", query: ["name"] },
    summary: "Keep a zip of skills (a zip the person chose, or a folder the app zipped) as a source: the raw bytes are the body. The `ref` that comes back is given to `marketplace.inspect` and `marketplace.add` with kind `skills`",
    params: z.strictObject({ name: str.min(1).meta({ description: "The file name (query): the import is named after it" }) }),
    result: z.object({ ref: str, name: str.meta({ description: "The name the import will have" }), bytes: Count }),
    errors,
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
]);
