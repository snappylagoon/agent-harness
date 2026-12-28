/**
 * Architecture policy: dependency direction between workspace layers and the
 * places allowed to import a concrete plugin.
 *
 * The policy is pure: it receives one resolved {@link ArchitectureEdge} and
 * returns `Diagnostic[]` without reading the checkout, rescanning or mutating
 * the edge. Public-entry rules (private subpaths, repo-only wildcards, relative
 * source paths and undeclared dependencies) belong to `ArchitecturePublicEntry`
 * and are deliberately not repeated here.
 *
 * Package identity drives classification (`@scope/client-sdk`, `@scope/ui-sdk`,
 * `@scope/plugin-sdk`, plugin role, app folder, tooling), so a moved or
 * overlapping folder name cannot turn a plugin or SDK into another layer.
 */

import type { ArchitectureEdge, Diagnostic } from "./Architecture";
import { ENGINE_SCOPE } from "./Names";

export const ARCHITECTURE_DEPENDENCY_DIRECTION_RULE = "architecture-dependency-direction";
export const ARCHITECTURE_COMPOSITION_ROOT_RULE = "architecture-composition-root";

type Kind = "client-sdk" | "ui-sdk" | "plugin-sdk" | "plugin" | "app" | "tooling" | "package";

type RootKind = "host" | "api" | "app" | "cli";

/**
 * Engine packages whose public authoring entries the plugin SDK may re-export.
 * This is the SDK's approved dependency set (docs/PACKAGES.md, plugin-sdk
 * package dependencies), not every workspace package: host, the storage
 * drivers and other engine packages stay outside the authoring SDK.
 */
const PLUGIN_SDK_AUTHORING_PACKAGES: ReadonlySet<string> = new Set([
  "agent",
  "core",
  "harnesses",
  "kernel",
  "project-git",
  "protocol",
  "script-runner",
  "sessions",
  "storage",
]);

/** Host/runtime implementations that must never be pulled into the SDK, mirroring scripts/PluginSdkIsolation.ts. */
const PLUGIN_SDK_FORBIDDEN_AUTHORING_TARGETS: readonly RegExp[] = [
  /(?:^|\/)packages\/kernel\/src\/Boot\.ts$/,
  /(?:^|\/)packages\/storage\/src\/orm\//,
  /(?:^|\/)packages\/script-runner\/src\/Run\.ts$/,
  /(?:^|\/)packages\/core\/src\/bindings\/bedrock\/Binding\.ts$/,
  /(?:^|\/)packages\/agent\/src\/(?:Agent\.ts|default\/(?:graphs|nodes)\/.*|tools\/(?:Transports|Mcp|Local|Union|Own|Screen|Hosted)\.ts)$/,
];

function toForward(path: string): string {
  return path.replaceAll("\\", "/");
}

function identityOf(name: string): string {
  return name.startsWith(ENGINE_SCOPE) ? name.slice(ENGINE_SCOPE.length) : name;
}

function kindOf(pkg: NonNullable<ArchitectureEdge["target"]>): Kind {
  const identity = identityOf(pkg.name);
  if (identity === "client-sdk") return "client-sdk";
  if (identity === "ui-sdk") return "ui-sdk";
  if (identity === "plugin-sdk") return "plugin-sdk";
  if (identity === "plugin-lint") return "tooling";
  if (pkg.role === "plugin" || identity.startsWith("plugin-")) return "plugin";
  if (pkg.dir.startsWith("apps/")) return "app";
  if (pkg.dir.startsWith("tooling/")) return "tooling";
  return "package";
}

function isSamePackage(edge: ArchitectureEdge): boolean {
  const { from, target } = edge;
  return target !== null && (target.dir === from.dir || target.name === from.name);
}

function diagnostic(rule: string, edge: ArchitectureEdge, owner: string, fix: string): Diagnostic {
  const file = `${toForward(edge.from.dir)}/${toForward(edge.finding.file)}`;
  return {
    rule,
    file,
    line: edge.finding.line,
    specifier: edge.finding.specifier,
    owner,
    fix,
    form: edge.finding.form,
  };
}

type Violation = { readonly owner: string; readonly targetName: string; readonly fix: string };

function libraryTargetViolation(from: ArchitectureEdge["from"], targetKind: Kind, owner: string): Violation | null {
  if (targetKind === "app") {
    return {
      owner,
      targetName: owner,
      fix: `apps are composition roots and cannot be reusable dependencies: move shared code into a package or SDK instead of importing ${owner}`,
    };
  }
  if (targetKind === "client-sdk") {
    return {
      owner,
      targetName: owner,
      fix: `engine libraries and tooling must not depend on the application-facing client SDK ${owner}; use protocol/transport contracts or keep client code in an app`,
    };
  }
  if (targetKind === "plugin") {
    if (from.role === "composition") return null;
    return {
      owner,
      targetName: owner,
      fix: `engine libraries stay independent of concrete extensions: remove the dependency on ${owner}, use its SDK contract, or compose it in host/API/UI composition modules`,
    };
  }
  return null;
}

function explicitPublicSubpaths(manifest: NonNullable<ArchitectureEdge["target"]>["manifest"]): ReadonlySet<string> {
  const entries = new Set<string>();
  for (const [key, value] of Object.entries(manifest.exports ?? {})) {
    if (key.includes("*")) continue;
    const runtime = typeof value === "object" && value !== null && "default" in value
      ? (value as { readonly default?: unknown }).default
      : value;
    if (typeof runtime !== "string") continue;
    entries.add(key === "." ? "" : key.replace(/^\.\//, ""));
  }
  return entries;
}

/** The approved engine authoring boundary for one plugin-SDK edge, or null when allowed. */
function pluginSdkAuthoringViolation(edge: ArchitectureEdge, target: NonNullable<ArchitectureEdge["target"]>): Violation | null {
  const identity = identityOf(target.name);
  const owner = target.name;
  if (!PLUGIN_SDK_AUTHORING_PACKAGES.has(identity)) {
    return {
      owner,
      targetName: owner,
      fix: `the plugin SDK may depend only on approved engine authoring contracts (${[...PLUGIN_SDK_AUTHORING_PACKAGES].join(", ")}), not ${owner}; keep host internals and unapproved engine packages out of the SDK`,
    };
  }

  const qualified = `${ENGINE_SCOPE}${identity}`;
  const specifier = edge.finding.specifier;
  let subpath: string | null = null;
  if (specifier === qualified) {
    subpath = "";
  } else if (specifier.startsWith(`${qualified}/`)) {
    const rest = specifier.slice(qualified.length + 1);
    if (rest !== "" && !rest.startsWith("/") && !rest.split("/").includes("..")) {
      subpath = rest;
    }
  }
  if (subpath === null) {
    return {
      owner,
      targetName: owner,
      fix: `the plugin SDK must reach approved authoring entries through ${qualified} (not relative, aliased or internal paths); replace "${specifier}" with a public authoring entry of ${owner}`,
    };
  }

  const repoTarget = edge.repoTarget === undefined ? undefined : toForward(edge.repoTarget);
  const forbidden = (identity === "kernel" && (subpath === "Boot" || subpath.startsWith("Boot/")))
    || (repoTarget !== undefined && PLUGIN_SDK_FORBIDDEN_AUTHORING_TARGETS.some((pattern) => pattern.test(repoTarget)));
  const explicit = explicitPublicSubpaths(target.manifest).has(subpath);
  if (forbidden || !explicit) {
    return {
      owner,
      targetName: owner,
      fix: `the plugin SDK may re-export only explicit public authoring entries of approved engine packages; ${specifier} is an internal or non-public path of ${owner}`,
    };
  }
  return null;
}

/** The forbidden direction for one workspace edge, or null when the edge is allowed. */
function directionViolation(edge: ArchitectureEdge, targetKind: Kind): Violation | null {
  const from = edge.from;
  const target = edge.target!;
  const fromKind = kindOf(from);
  const owner = target.name;

  if (fromKind === "plugin") {
    if (identityOf(target.name) === "plugin-sdk") return null;
    return {
      owner,
      targetName: owner,
      fix: `plugins may depend only on the public plugin SDK; remove the dependency on ${owner} and move shared code behind an SDK contract or compose it in a host or API module`,
    };
  }

  if (fromKind === "client-sdk") {
    const identity = identityOf(target.name);
    if (identity === "protocol" || identity === "openrouter") return null;
    return {
      owner,
      targetName: owner,
      fix: `the client SDK is protocol/transport only; remove the dependency on ${owner} and move engine, host, plugin or app code behind protocol/transport contracts`,
    };
  }

  if (fromKind === "ui-sdk") {
    const identity = identityOf(target.name);
    if (identity === "protocol" || identity === "openrouter") return null;
    return {
      owner,
      targetName: owner,
      fix: `the UI SDK carries browser UI contracts only; remove the dependency on backend package ${owner} and pass host data through UI SDK types`,
    };
  }

  if (fromKind === "plugin-sdk") {
    if (targetKind === "plugin") {
      return {
        owner,
        targetName: owner,
        fix: `the plugin SDK must not depend on concrete plugin ${owner}; keep only approved authoring contracts and let a composition root import the plugin`,
      };
    }
    if (targetKind === "app") {
      return {
        owner,
        targetName: owner,
        fix: `the plugin SDK must not depend on application ${owner}; depend only on approved engine authoring contracts`,
      };
    }
    if (targetKind === "ui-sdk") {
      if (edge.finding.typeOnly) return null;
      return {
        owner,
        targetName: owner,
        fix: `the plugin SDK may reference UI SDK browser contracts type-only; remove the runtime import of ${owner}`,
      };
    }
    if (targetKind === "client-sdk" || targetKind === "plugin-sdk" || targetKind === "tooling") {
      return {
        owner,
        targetName: owner,
        fix: `the plugin SDK may depend only on approved engine authoring contracts, not ${owner}`,
      };
    }
    return pluginSdkAuthoringViolation(edge, target);
  }

  if (fromKind === "app") {
    // App -> app direction is allowed (CLI/API composition); internals are
    // rejected by the public-entry policy. Concrete plugin imports are limited
    // to actual composition modules by the composition-root policy below.
    return null;
  }

  // Engine packages (including the host composition roots) and tooling.
  if (fromKind === "tooling" && targetKind === "plugin") {
    return {
      owner,
      targetName: owner,
      fix: `tooling must stay independent of concrete plugin ${owner}; target the plugin SDK contract or an engine package`,
    };
  }
  return libraryTargetViolation(from, targetKind, owner);
}

function compositionRootKind(from: ArchitectureEdge["from"]): RootKind | null {
  if (from.role !== "composition") return null;
  switch (identityOf(from.name)) {
    case "host":
      return "host";
    case "api":
      return "api";
    case "app":
      return "app";
    case "cli":
      return "cli";
    default:
      return null;
  }
}

/**
 * Composition modules are actual wiring points, not every file of a
 * composition package: a `*Bindings` / `*Modules` / `*Module` module (or the
 * host `Host.ts`) under `src/`, UI integration under the app's
 * `src/features/` or `src/modules/`, and CLI command modules under
 * `src/commands/`. Type-only imports are a legitimate contract boundary.
 */
const COMPOSITION_MODULE_STEM = /^(?:Host|[A-Za-z0-9]*Bindings|[A-Za-z0-9]*Modules?)$/;

function isCompositionModule(kind: RootKind, file: string): boolean {
  const rel = toForward(file).replace(/^\.\//, "");
  if (!rel.startsWith("src/")) return false;
  if (kind === "cli" && /^src\/commands\/[^/]+\.(?:d\.)?[cm]?[jt]sx?$/.test(rel)) return true;

  const base = rel.slice(rel.lastIndexOf("/") + 1);
  const stem = base.replace(/\.(?:d\.)?[cm]?[jt]sx?$/, "");
  if (!COMPOSITION_MODULE_STEM.test(stem)) return false;
  if (kind === "app") return /^src\/(?:features|modules)\//.test(rel);
  return true;
}

/** The composition-root violation for one concrete plugin import, or null when placed correctly. */
function compositionRootViolation(edge: ArchitectureEdge, targetKind: Kind): Violation | null {
  if (targetKind !== "plugin") return null;
  if (edge.finding.typeOnly) return null;
  if (edge.from.role !== "composition") return null;

  const kind = compositionRootKind(edge.from);
  if (kind !== null && isCompositionModule(kind, edge.finding.file)) return null;

  const target = edge.target!;
  const file = `${toForward(edge.from.dir)}/${toForward(edge.finding.file)}`;
  return {
    owner: target.name,
    targetName: target.name,
    fix: `concrete plugin ${target.name} may only be imported from an actual composition module (a *Bindings/*Modules module, host Host.ts, or a UI features/modules *Module/*Bindings module); move this runtime wiring out of ${file} or pass the service through a contract`,
  };
}

/**
 * The `architecture-dependency-direction` and `architecture-composition-root`
 * policy for one resolved module edge.
 */
export function architectureDirection(edge: ArchitectureEdge): Diagnostic[] {
  const { target } = edge;
  if (target === null || isSamePackage(edge)) return [];

  const targetKind = kindOf(target);
  const direction = directionViolation(edge, targetKind);
  if (direction !== null) {
    return [diagnostic(ARCHITECTURE_DEPENDENCY_DIRECTION_RULE, edge, direction.owner, direction.fix)];
  }

  const composition = compositionRootViolation(edge, targetKind);
  if (composition !== null) {
    return [diagnostic(ARCHITECTURE_COMPOSITION_ROOT_RULE, edge, composition.owner, composition.fix)];
  }

  return [];
}
