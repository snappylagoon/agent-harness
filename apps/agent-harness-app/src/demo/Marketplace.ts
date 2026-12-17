import { unzipSync } from "fflate";

import { WireErrorCode } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import type { DemoContext } from "./Context";
import { countsOf, skillTokensOf } from "./Commands";
import { readBytes } from "./Files";

// The marketplace in the demo world (docs/MARKETPLACE.md, "The app"): any `owner/repo` is a marketplace of two plugins, a plugin installs only when trusted,
// and a repository of skills imports as a bundle. Nothing is fetched: the answers are fixed, but the order of the engine is kept (not configured for a plain
// token, needs trust before anything is kept, in use, already). What is installed or imported is what `skills.list` then shows.

type Dict = Record<string, unknown>;

const PLUGINS = [
  { plugin: "writing-kit", description: "Plain-language editing and release notes", version: "1.2.0", skills: ["edit-prose", "release-notes"], scripts: [] as string[] },
  { plugin: "repo-tools", description: "Commit and review helpers that run git", version: "0.4.1", skills: ["commit-message", "review-diff", "changelog"], scripts: ["skills/changelog/scripts/collect.sh"] },
];

const IMPORT_SKILLS = ["deploy", "rollback", "summarize"];

type Marketplace = { name: string; source: string; kind: "directory" | "git" };
type Installed = { spec: string; scope: string; version: string; commit: string | null; enabled: boolean };
type Import = { name: string; source: string; id: string; commit: string | null; addedAt: string; skills: string[] };

/** A zip the person sent, waiting to be inspected and imported: the skills and script files read from it. */
type Upload = { file: string; name: string; skills: string[]; scripts: string[] };

const nameOf = (source: string): string =>
  (source.replace(/[\\/]+$/, "").replace(/\.(git|zip)$/i, "").split(/[\\/:]/).pop() ?? "source").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "source";

/** The demo's skills (the static ones come from the commands part), plus what the marketplace installed and the imports brought. */
export function createMarketplace(context: DemoContext, baseSkills: readonly Dict[]): { readonly script: Script } {
  const marketplaces: Marketplace[] = [];
  const installed: Installed[] = [];
  const imports: Import[] = [];
  const uploads = new Map<string, Upload>();
  let uploaded = 0;

  const operatorOnly = (): void => {
    if (!context.operator) {
      throw fail("token_scope_forbidden", "This needs the config:admin scope");
    }
  };
  const done = (kind: string, ref: string, name: string, message: string, changed = true): Dict => ({ kind, ref, name, message, changed });
  const contentsOf = (name: string, version: string | null, skills: number, scripts: string[]): Dict => ({ name, version, skills, commands: 0, scripts, hooks: false, mcp: false, apps: false, agents: [] });
  const catalogue = (market: string) => PLUGINS.map((one) => ({ plugin: one.plugin, marketplace: market, description: one.description, version: one.version }));
  const pluginOf = (ref: string): { entry: (typeof PLUGINS)[number]; market: string } => {
    const at = ref.lastIndexOf("@");
    const entry = PLUGINS.find((one) => one.plugin === ref.slice(0, at));
    const market = marketplaces.find((one) => one.name === ref.slice(at + 1));
    if (at < 1 || entry === undefined || market === undefined) {
      throw fail("marketplace_not_found", `${ref} is not listed by an added marketplace`, { spec: ref });
    }
    return { entry, market: market.name };
  };
  const needsTrust = (ref: string, source: string, contents: Dict): never => {
    throw fail(WireErrorCode.MarketplaceNeedsTrust, `${ref} must be trusted before it is installed: it ships ${String(contents["skills"])} skill(s) and ${(contents["scripts"] as string[]).length} script file(s)`, { spec: ref, source, commit: null, contents });
  };
  /** What the engine reads from a zip: a folder with a SKILL.md is a skill, and a file that is not prose or data could run (the wrapper folder of a download is taken off). */
  const readZip = (file: string, bytes: Uint8Array): Upload => {
    let entries: string[];
    try {
      entries = Object.keys(unzipSync(bytes)).filter((name) => !name.endsWith("/") && !name.startsWith("__MACOSX/"));
    } catch {
      throw fail("marketplace_invalid", "this zip cannot be read");
    }
    const tops = new Set(entries.map((name) => name.split("/")[0]));
    const wrapper = tops.size === 1 && entries.every((name) => name.includes("/")) ? `${[...tops][0]}/` : "";
    const names = entries.map((name) => name.slice(wrapper.length));
    const skills = names.filter((name) => name === "SKILL.md" || name.endsWith("/SKILL.md")).map((name) => name.split("/").slice(-2, -1)[0] ?? nameOf(file));
    const scripts = names.filter((name) => !/\.(md|txt|json|ya?ml)$/i.test(name) || /(^|\/)(scripts|bin)\//.test(name)).map((name) => `src/${name}`);
    return { file, name: nameOf(file), skills, scripts };
  };
  const uploadOf = (ref: string): Upload | undefined => uploads.get(ref);
  const emptyZip = (up: Upload): never => {
    throw fail("marketplace_invalid", `${up.file} has no SKILL.md within 5 folders: it is not a skill repository`);
  };
  const scopeOf = (scope: unknown): string => (typeof scope === "string" ? scope : "user");

  const script: Script = {
    "marketplace.upload": async (params: Dict, request: { readonly body?: Parameters<typeof readBytes>[0] }) => {
      operatorOnly();
      const bytes = await readBytes(request.body);
      if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
        throw fail("marketplace_invalid", "this is not a zip file");
      }
      const file = String(params["name"]).replace(/^.*[\\/]/, "");
      const up = readZip(/\.zip$/i.test(file) ? file : `${file}.zip`, bytes);
      uploaded += 1;
      const ref = `uploads/${uploaded}/${up.file}`;
      uploads.set(ref, up);
      return { ref, name: up.name, bytes: bytes.length };
    },
    "skills.list": () => ({
      items: [
        ...baseSkills.map((skill) => ({ ...skill, ...countsOf(String(skill["name"])), scope: null, linkedTools: [] })),
        ...installed.filter((one) => one.enabled).flatMap((one) => {
          const { entry } = pluginOf(one.spec);
          return entry.skills.map((skill) => ({ name: `${entry.plugin}:${skill}`, description: `${skill} from ${one.spec}`, loading: "on_demand", plugin: "bundles", inputs: [], origin: `bundle:${entry.plugin}`, editable: false, referenceCount: 0, brokenCount: 0, scope: null, linkedTools: [] }));
        }),
        ...imports.flatMap((one) => one.skills.map((skill) => ({ name: `${one.name}:${skill}`, description: `${skill} from ${one.source}`, loading: "on_demand", plugin: "bundles", inputs: [], origin: `bundle:${one.name}`, editable: false, referenceCount: 0, brokenCount: 0, scope: null, linkedTools: [] }))),
      ].map((row: Record<string, unknown>) => ({ ...row, ...skillTokensOf(String(row["name"]), String(row["description"])) })),
      nextCursor: null,
    }),
    "marketplace.list": () => {
      operatorOnly();
      return {
        marketplaces: marketplaces.map((one) => ({ ...one, plugins: PLUGINS.length })),
        plugins: marketplaces.flatMap((one) => catalogue(one.name).map((entry) => ({ ...entry, installed: installed.filter((held) => held.spec === `${entry.plugin}@${one.name}`).map((held) => held.scope) }))),
        installed: installed.map((one) => ({ ...one, installPath: `plugins/cache/${one.spec}`, present: true })),
        imports: imports.map(({ skills, ...one }) => ({ ...one, skills: skills.length })),
        scopes: ["user", "project", "local"],
      };
    },
    "marketplace.inspect": (params: Dict) => {
      operatorOnly();
      const ref = String(params["ref"]);
      if (params["kind"] === "skills" && uploadOf(ref) !== undefined) {
        const up = uploadOf(ref)!;
        return up.skills.length === 0
          ? emptyZip(up)
          : { kind: "skills", ref, name: up.name, version: null, source: `upload:${up.file}`, commit: null, contents: contentsOf(up.name, null, up.skills.length, up.scripts), skillNames: up.skills };
      }
      if (params["kind"] === "skills") {
        const name = nameOf(ref);
        return { kind: "skills", ref, name, version: null, source: `github:${ref}`, commit: "9f3c2ab41d07", contents: contentsOf(name, null, IMPORT_SKILLS.length, ["skills/devops/deploy/scripts/run.sh"]), skillNames: IMPORT_SKILLS };
      }
      const { entry } = pluginOf(ref);
      return { kind: "plugin", ref, name: ref, version: entry.version, source: `github:${ref.slice(ref.lastIndexOf("@") + 1)}`, commit: "4be1d09a77c2", contents: contentsOf(entry.plugin, entry.version, entry.skills.length, entry.scripts), skillNames: [] };
    },
    "marketplace.add": (params: Dict) => {
      operatorOnly();
      const ref = String(params["ref"]);
      switch (params["kind"]) {
        case "marketplace": {
          if (!/^[\w.-]+\/[\w.-]+$/.test(ref) && !/^(https?:\/\/|git@)/.test(ref)) {
            throw fail("marketplace_invalid", `"${ref}" is not a folder, owner/repo or a git URL`, {});
          }
          const name = nameOf(ref);
          if (marketplaces.some((one) => one.name === name)) {
            throw fail("marketplace_already", `a marketplace named ${name} is already added`, { name });
          }
          marketplaces.push({ name, source: ref, kind: "git" });
          return done("marketplace", ref, name, `Added ${name}: ${PLUGINS.length} plugin(s).`);
        }
        case "plugin": {
          const { entry } = pluginOf(ref);
          if (params["trusted"] !== true) {
            return needsTrust(ref, "github:demo", contentsOf(entry.plugin, entry.version, entry.skills.length, entry.scripts));
          }
          const scope = scopeOf(params["scope"]);
          if (installed.some((one) => one.spec === ref && one.scope === scope)) {
            return done("plugin", ref, ref, `Already installed: ${ref} ${entry.version} (${scope}).`, false);
          }
          installed.push({ spec: ref, scope, version: entry.version, commit: "4be1d09a77c2", enabled: true });
          return done("plugin", ref, ref, `Installed ${ref} ${entry.version} (${scope}).`);
        }
        default: {
          const up = uploadOf(ref);
          if (up !== undefined) {
            if (up.skills.length === 0) {
              emptyZip(up);
            }
            if (params["trusted"] !== true) {
              return needsTrust(ref, `upload:${up.file}`, contentsOf(up.name, null, up.skills.length, up.scripts));
            }
            if (imports.some((one) => one.name === up.name)) {
              throw fail("marketplace_already", `a skill repository named ${up.name} is already imported`, { name: up.name });
            }
            imports.push({ name: up.name, source: `uploaded ${up.file}`, id: `upload:${up.file}`, commit: null, addedAt: context.now(), skills: up.skills });
            uploads.delete(ref);
            return done("skills", ref, up.name, `Imported ${up.name}: ${up.skills.length} skill(s).`);
          }
          const name = nameOf(ref);
          if (params["trusted"] !== true) {
            return needsTrust(ref, `github:${ref}`, contentsOf(name, null, IMPORT_SKILLS.length, ["skills/devops/deploy/scripts/run.sh"]));
          }
          if (imports.some((one) => one.name === name)) {
            throw fail("marketplace_already", `a skill repository named ${name} is already imported`, { name });
          }
          imports.push({ name, source: ref, id: `github:${ref}`, commit: "9f3c2ab41d07", addedAt: context.now(), skills: IMPORT_SKILLS });
          return done("skills", ref, name, `Imported ${name}: ${IMPORT_SKILLS.length} skill(s).`);
        }
      }
    },
    "marketplace.update": (params: Dict) => {
      operatorOnly();
      const ref = String(params["ref"]);
      if (params["kind"] === "marketplace") {
        if (!marketplaces.some((one) => one.name === ref)) {
          throw fail("marketplace_not_found", `no marketplace named ${ref}`, { name: ref });
        }
        return done("marketplace", ref, ref, `Updated ${ref}: ${PLUGINS.length} plugin(s).`);
      }
      if (params["kind"] === "skills" && imports.some((one) => one.name === ref && one.id.startsWith("upload:"))) {
        throw fail("marketplace_invalid", `${ref} was uploaded as a file: remove it and upload the new zip to replace it`, { name: ref });
      }
      if (params["trusted"] !== true) {
        const contents = contentsOf(ref, null, IMPORT_SKILLS.length, []);
        return needsTrust(ref, "github:demo", contents);
      }
      if (params["kind"] === "plugin" && !installed.some((one) => one.spec === ref)) {
        throw fail("marketplace_not_found", `${ref} is not installed`, { spec: ref });
      }
      if (params["kind"] === "skills" && !imports.some((one) => one.name === ref)) {
        throw fail("marketplace_not_found", `no skill repository named ${ref} is imported`, { name: ref });
      }
      return done(String(params["kind"]), ref, ref, `Already at the latest: ${ref}.`, false);
    },
    "marketplace.remove": (params: Dict) => {
      operatorOnly();
      const ref = String(params["ref"]);
      const kind = String(params["kind"]);
      if (kind === "marketplace") {
        const using = installed.filter((one) => one.spec.endsWith(`@${ref}`));
        if (!marketplaces.some((one) => one.name === ref)) {
          throw fail("marketplace_not_found", `no marketplace named ${ref}`, { name: ref });
        }
        if (using.length > 0) {
          throw fail("marketplace_in_use", `${ref} still has ${using.length} plugin(s) installed: ${using.map((one) => one.spec).join(", ")}`, { installed: using.map((one) => one.spec) });
        }
        marketplaces.splice(marketplaces.findIndex((one) => one.name === ref), 1);
      } else if (kind === "plugin") {
        const at = installed.findIndex((one) => one.spec === ref && (params["scope"] === undefined || one.scope === params["scope"]));
        if (at < 0) {
          throw fail("marketplace_not_found", `${ref} is not installed`, { spec: ref });
        }
        installed.splice(at, 1);
      } else {
        const at = imports.findIndex((one) => one.name === ref);
        if (at < 0) {
          throw fail("marketplace_not_found", `no skill repository named ${ref} is imported`, { name: ref });
        }
        imports.splice(at, 1);
      }
      return done(kind, ref, ref, `Removed ${ref}.`);
    },
    "marketplace.set_enabled": (params: Dict) => {
      operatorOnly();
      const ref = String(params["ref"]);
      const held = installed.find((one) => one.spec === ref && (params["scope"] === undefined || one.scope === params["scope"]));
      if (held === undefined) {
        throw fail("marketplace_not_found", `${ref} is not installed`, { spec: ref });
      }
      held.enabled = params["enabled"] === true;
      return done("plugin", ref, ref, `${held.enabled ? "Enabled" : "Disabled"} ${ref}.`);
    },
  };
  return { script };
}
