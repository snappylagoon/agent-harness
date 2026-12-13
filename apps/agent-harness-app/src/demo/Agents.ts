import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import { parseYaml, toYaml } from "../lib/Yaml";
import type { DemoVersions } from "./Versions";

// The agents of the demo world (docs/AGENTS.md): the catalogue `agents.list` and `agents.get` answer, and `agents.save`, `agents.delete`, `agents.import`
// and `agents.export`, with no host behind it. Two shipped examples, one of the user's that names a skill the demo has and a server it does not (so
// `missing` has something to show), and one of a bundle. The catalogue lives in memory, so a save or a delete shows in the next list. The checks are a small
// copy of the engine's (the same keys, the same refusals by key) over the YAML subset of `lib/Yaml.ts`.

type Json = Record<string, unknown>;
type Requires = { skills: { name: string; hash: string | null }[]; mcp: string[]; tools: string[] };
type Missing = { skills: string[]; mcp: string[]; tools: string[] };
type Stored = { id: string; origin: string; canEdit: boolean; definition: Json };
type Problem = { path: string; message: string };

/** What this demo host has: the others are missing. */
const HAS: Missing = {
  skills: ["house-style"],
  mcp: ["docs"],
  tools: ["bash"],
};

const SKILL_TEXT: Readonly<Record<string, { description: string; body: string }>> = { "house-style": { description: "Our house style", body: "Write short sentences. Name the file and the line." } };

const TOP = ["version", "agent", "description", "instructions", "instructionsFile", "model", "reasoning", "skills", "mcp", "tools", "limits", "approvals"];
const NEVER = ["command", "args", "env", "cwd", "url", "headers"];
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ACCESS = ["read", "write", "delete"];

const SEED: Stored[] = [
  {
    id: "orchestrator",
    origin: "shipped",
    canEdit: false,
    definition: {
      version: 1,
      agent: "orchestrator",
      description: "Plans the work and delegates exploration, building and review to other agents",
      instructions: "You plan, split the work into tasks and hand each to a sub-agent with a full brief.",
      tools: { enabled: ["bash"], access: "read" },
    },
  },
  {
    id: "code-reviewer",
    origin: "shipped",
    canEdit: false,
    definition: {
      version: 1,
      agent: "code-reviewer",
      description: "Reviews a change for bugs and risks; reports, never edits",
      instructions: "You review code. Report each problem with the file and the line. Never edit a file.",
      tools: { enabled: ["bash"], access: "read" },
    },
  },
  {
    id: "researcher",
    origin: "shipped",
    canEdit: false,
    definition: {
      version: 1,
      agent: "researcher",
      description: "Finds and reads sources, then answers with what they say and where it came from",
      instructions: "You answer a question from sources. Name each source. Never write or change a file.",
      tools: { enabled: ["bash"], access: "read" },
    },
  },
  {
    id: "release-notes-writer",
    origin: "user",
    canEdit: true,
    definition: {
      version: 1,
      agent: "release-notes-writer",
      description: "Writes release notes from the pull requests of a repository",
      instructions: "List the merged pull requests, group them by kind, and write one line for each.",
      model: "demo:careful",
      skills: [{ name: "house-style" }],
      mcp: ["github"],
    },
  },
  {
    id: "acme:triage",
    origin: "bundle:acme",
    canEdit: false,
    definition: {
      version: 1,
      agent: "triage",
      description: "Sorts new issues by severity and owner",
      instructions: "Read each issue, rate its severity with the guide, and name the owner.",
      skills: [{ name: "acme:severity-guide", hash: "0123456789ab" }],
    },
  },
];

const asRecord = (value: unknown): Json | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null);
const text = (value: unknown): string => (typeof value === "string" ? value.replaceAll("\r\n", "\n").trim() : "");
const unique = (items: readonly unknown[]): string[] => [...new Set(items.filter((item): item is string => typeof item === "string"))].sort();

/** The checks of the engine's loader that matter to the demo: the keys, what a file never carries, and the shapes. */
function problemsOf(raw: unknown): Problem[] {
  const file = asRecord(raw);
  if (file === null) {
    return [{ path: "", message: "an agent file is a mapping of keys" }];
  }
  const out: Problem[] = [];
  for (const key of Object.keys(file)) {
    if (NEVER.includes(key)) {
      out.push({ path: key, message: "an agent file never carries a command, an address or headers" });
    } else if (!TOP.includes(key)) {
      out.push({ path: key, message: "unknown key" });
    }
  }
  if (file["version"] !== 1) {
    out.push({ path: "version", message: "version must be 1" });
  }
  if (typeof file["agent"] !== "string" || !SLUG.test(file["agent"])) {
    out.push({ path: "agent", message: "the name is lowercase words joined by hyphens" });
  }
  if (text(file["description"]) === "") {
    out.push({ path: "description", message: "a description is needed: it is what a picker shows" });
  }
  if ((text(file["instructions"]) === "") === (text(file["instructionsFile"]) === "")) {
    out.push({ path: "instructions", message: "give instructions or instructionsFile, one of the two" });
  }
  const tools = asRecord(file["tools"]);
  for (const key of Object.keys(tools ?? {}).filter((one) => one !== "enabled" && one !== "access")) {
    out.push({ path: `tools.${key}`, message: "unknown key" });
  }
  if (tools?.["access"] !== undefined && !ACCESS.includes(String(tools["access"]))) {
    out.push({ path: "tools.access", message: "access is read, write or delete" });
  }
  const limits = asRecord(file["limits"]);
  for (const [key, value] of Object.entries(limits ?? {})) {
    if (!["maxSteps", "maxTotalTokens", "maxSeconds", "maxCostUsd", "maxOperationTokens"].includes(key)) {
      out.push({ path: `limits.${key}`, message: "unknown key" });
    } else if (typeof value !== "number" || value <= 0) {
      out.push({ path: `limits.${key}`, message: "a limit is a positive number" });
    }
  }
  if (file["skills"] !== undefined && !Array.isArray(file["skills"])) {
    out.push({ path: "skills", message: "skills is a list" });
  }
  if (file["mcp"] !== undefined && !Array.isArray(file["mcp"])) {
    out.push({ path: "mcp", message: "mcp is a list of server names" });
  }
  return out;
}

/** The one spelling of a definition (skills as `{ name }`, sets sorted, text trimmed, empty groups dropped). */
function normalise(file: Json): Json {
  const seen = new Set<string>();
  const skills = ((file["skills"] as unknown[] | undefined) ?? [])
    .map((one) => (typeof one === "string" ? { name: one } : (one as Json)))
    .filter((one) => typeof one["name"] === "string" && !seen.has(one["name"] as string) && seen.add(one["name"] as string));
  const tools = asRecord(file["tools"]);
  const enabled = tools?.["enabled"] === undefined ? undefined : unique(tools["enabled"] as unknown[]);
  const group = (value: Json | null, extra: Json = {}): Json | undefined => {
    const merged = { ...(value ?? {}), ...extra };
    return Object.keys(merged).length === 0 ? undefined : merged;
  };
  const out: Json = {
    version: 1,
    agent: file["agent"],
    description: text(file["description"]),
    instructions: text(file["instructions"]) === "" ? undefined : text(file["instructions"]),
    instructionsFile: text(file["instructionsFile"]) === "" ? undefined : text(file["instructionsFile"]),
    model: file["model"],
    reasoning: file["reasoning"],
    skills: skills.length === 0 ? undefined : skills,
    mcp: Array.isArray(file["mcp"]) && file["mcp"].length > 0 ? unique(file["mcp"]) : undefined,
    tools: group(tools, enabled === undefined ? {} : { enabled }),
    limits: group(asRecord(file["limits"])),
    approvals: group(asRecord(file["approvals"])),
  };
  return Object.fromEntries(Object.entries(out).filter(([, value]) => value !== undefined));
}

/** Twelve hex digits of the normalised definition: the demo's revision. */
function revisionOf(definition: Json): string {
  const sorted = (value: unknown): unknown => (Array.isArray(value) ? value.map(sorted) : asRecord(value) === null ? value : Object.fromEntries(Object.keys(value as Json).sort().map((key) => [key, sorted((value as Json)[key])])));
  const source = JSON.stringify(sorted(definition));
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let at = 0; at < source.length; at += 1) {
    a = Math.imul(a ^ source.charCodeAt(at), 16777619);
    b = Math.imul(b + source.charCodeAt(at), 2246822519) ^ (b >>> 13);
  }
  return `${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`.slice(0, 12);
}

function requiresOf(definition: Json): Requires {
  const skills = ((definition["skills"] as Json[] | undefined) ?? []).filter((one) => one["body"] === undefined).map((one) => ({ name: one["name"] as string, hash: typeof one["hash"] === "string" ? one["hash"] : null }));
  return { skills, mcp: (definition["mcp"] as string[] | undefined) ?? [], tools: ((asRecord(definition["tools"])?.["enabled"] as string[] | undefined) ?? []) };
}

const missingOf = (requires: Requires): Missing => ({
  skills: requires.skills.map((skill) => skill.name).filter((name) => !HAS.skills.includes(name)),
  mcp: requires.mcp.filter((name) => !HAS.mcp.includes(name)),
  tools: requires.tools.filter((name) => !HAS.tools.includes(name)),
});

const listedOf = (one: Stored, versions: DemoVersions): Json => {
  const requires = requiresOf(one.definition);
  return {
    id: one.id,
    name: one.definition["agent"],
    description: one.definition["description"],
    origin: one.origin,
    canEdit: one.canEdit,
    revision: revisionOf(one.definition),
    // only an agent of the user's or the project's folder has a history
    version: one.canEdit ? versions.latest("agent", `${one.origin}:${one.id}`) : null,
    model: (one.definition["model"] as string | undefined) ?? null,
    requires,
    missing: missingOf(requires),
  };
};

const detailOf = (one: Stored, versions: DemoVersions): Json => ({ ...listedOf(one, versions), definition: one.definition, yaml: toYaml(one.definition) });

export function createAgents(versions: DemoVersions): Script {
  const agents: Stored[] = SEED.map((one) => ({ ...one, definition: normalise(one.definition) }));
  const find = (id: unknown): Stored => {
    const found = agents.find((one) => one.id === id);
    if (found === undefined) {
      throw fail("agent_not_found", `no agent named '${String(id)}'`);
    }
    return found;
  };

  /** The definition a call gave (text or object, one of the two), read and checked: the normalised definition, or the problems. */
  const read = (params: Record<string, unknown>): { definition: Json } | { problems: Problem[] } => {
    const yaml = params["yaml"];
    const given = params["definition"];
    if ((yaml === undefined) === (given === undefined)) {
      throw fail("invalid_input", "give the agent as yaml or as definition, one of the two");
    }
    let file: unknown = given;
    if (typeof yaml === "string") {
      try {
        file = parseYaml(yaml);
      } catch (error) {
        return { problems: [{ path: "", message: `the text is not YAML this app can read: ${error instanceof Error ? error.message : String(error)}` }] };
      }
    }
    const problems = problemsOf(file);
    return problems.length > 0 ? { problems } : { definition: normalise(file as Json) };
  };

  const save = (params: Record<string, unknown>): { agent: Json; version: number } => {
    const replacing = params["agentId"] === undefined ? undefined : find(params["agentId"]);
    if (replacing !== undefined && !replacing.canEdit) {
      throw fail("agent_read_only", `'${replacing.id}' is a ${replacing.origin} agent and cannot be edited: duplicate it to edit`);
    }
    if (replacing !== undefined && params["expectedRevision"] !== undefined && params["expectedRevision"] !== revisionOf(replacing.definition)) {
      throw fail("version_conflict", `'${replacing.id}' changed since it was read`);
    }
    const checked = read(params);
    if ("problems" in checked) {
      throw fail("agent_invalid", `the agent is not valid: ${checked.problems.map((one) => (one.path === "" ? one.message : `${one.path}: ${one.message}`)).join("; ")}`, { errors: checked.problems });
    }
    const slug = checked.definition["agent"] as string;
    if (agents.some((one) => one.id === slug && one !== replacing)) {
      throw fail("agent_exists", `an agent named "${slug}" already exists`);
    }
    const stored: Stored = { id: slug, origin: params["scope"] === "project" ? "project" : (replacing?.origin ?? "user"), canEdit: true, definition: checked.definition };
    if (replacing === undefined) {
      agents.push(stored);
    } else {
      agents[agents.indexOf(replacing)] = stored;
    }
    const version = versions.record("agent", `${stored.origin}:${stored.id}`, { definition: stored.definition, yaml: toYaml(stored.definition), origin: stored.origin }, "app", typeof params["note"] === "string" ? params["note"] : null);
    return { agent: detailOf(stored, versions), version };
  };

  return {
    "agents.list": () => ({ items: agents.map((one) => listedOf(one, versions)), nextCursor: null }),
    "agents.get": (params) => ({ agent: detailOf(find(params["agentId"]), versions) }),
    "agents.save": (params) => save(params),
    "agents.delete": (params) => {
      const found = find(params["agentId"]);
      if (!found.canEdit) {
        throw fail("agent_read_only", `'${found.id}' is a ${found.origin} agent and cannot be removed`);
      }
      // the tombstone, recorded before the agent goes: a deleted agent stays restorable
      const version = versions.record("agent", `${found.origin}:${found.id}`, null);
      agents.splice(agents.indexOf(found), 1);
      return { version };
    },
    "agents.import": (params) => {
      const checked = read(params);
      if ("problems" in checked) {
        return { valid: false, errors: checked.problems, preview: null, exists: false, saved: null };
      }
      const { definition } = checked;
      const requires = requiresOf(definition);
      const exists = agents.some((one) => one.id === definition["agent"]);
      const saved = params["save"] === true ? save(params).agent : null;
      return {
        valid: true,
        errors: [],
        preview: { name: definition["agent"], description: definition["description"], revision: revisionOf(definition), model: (definition["model"] as string | undefined) ?? null, requires, missing: missingOf(requires), definition, yaml: toYaml(definition) },
        exists,
        saved,
      };
    },
    "agents.export": (params) => {
      const found = find(params["agentId"]);
      const inlined: string[] = [];
      const omitted: { name: string; reason: string }[] = [];
      const skills = ((found.definition["skills"] as Json[] | undefined) ?? []).map((skill) => {
        const name = skill["name"] as string;
        if (params["includeSkills"] !== true || skill["body"] !== undefined) {
          return skill;
        }
        const have = SKILL_TEXT[name];
        if (have === undefined) {
          omitted.push({ name, reason: "not on this host" });
          return skill;
        }
        inlined.push(name);
        return { name, ...have };
      });
      const definition = skills.length === 0 ? found.definition : { ...found.definition, skills };
      return { yaml: toYaml(definition), fileName: `${String(found.definition["agent"])}.agent.yaml`, inlined, omitted };
    },
  };
}
