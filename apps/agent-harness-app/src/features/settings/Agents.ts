import type { MethodResult } from "@agent-harness/client-sdk";

import { originLabel, missingText } from "../chat/AgentPicker";

// The pure part of the Agents tab of the settings screen (docs/AGENTS.md, "In the app"): the form of the editor and the definition it stands for, the
// panel of what an agent needs that this machine lacks, and the names of the exported file. The YAML itself is read and written by the engine.

export type AgentRow = MethodResult<"agents.list">["items"][number];
export type AgentMissing = AgentRow["missing"];
export type Definition = Record<string, unknown>;

export { originLabel, missingText };

/** What the form edits: the plain fields of a definition. The rest of a definition (inline skills, reasoning, approvals, other limits) is kept as it was. */
export type AgentForm = {
  agent: string;
  description: string;
  instructions: string;
  model: string;
  /** Name of the browser access profile (`""`: none). */
  browserProfile: string;
  /** Names of skills the host resolves, one per entry. */
  skills: string;
  /** Names of MCP servers. */
  mcp: string;
  /** Names of the tools the agent may use. */
  tools: string;
  /** `""` (not narrowed), `read`, `write` or `delete`. */
  access: string;
  maxSteps: string;
  maxSeconds: string;
};

export const ACCESS_CHOICES: readonly { readonly value: string; readonly label: string }[] = [
  { value: "", label: "Not narrowed" },
  { value: "read", label: "Read only" },
  { value: "write", label: "Read and write" },
  { value: "delete", label: "Read, write and delete" },
];

const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const words = (text: string): string[] => text.split(/[\s,]+/).filter((word) => word !== "");

/** A new agent: what the Agents tab opens for "New agent". */
export const NEW_DEFINITION: Definition = { version: 1, agent: "", description: "", instructions: "" };

/** The form of a definition: the names of its skills by reference (an inline skill is not in the form), its servers and tools, its two main limits. */
export function formOf(definition: Definition): AgentForm {
  const tools = record(definition["tools"]);
  const limits = record(definition["limits"]);
  return {
    agent: String(definition["agent"] ?? ""),
    description: String(definition["description"] ?? ""),
    instructions: String(definition["instructions"] ?? ""),
    model: String(definition["model"] ?? ""),
    browserProfile: String(definition["browser_profile"] ?? ""),
    skills: list(definition["skills"])
      .filter((one) => typeof one === "string" || record(one)["body"] === undefined)
      .map((one) => (typeof one === "string" ? one : String(record(one)["name"])))
      .join(", "),
    mcp: list(definition["mcp"]).join(", "),
    tools: list(tools["enabled"]).join(", "),
    access: String(tools["access"] ?? ""),
    maxSteps: limits["maxSteps"] === undefined ? "" : String(limits["maxSteps"]),
    maxSeconds: limits["maxSeconds"] === undefined ? "" : String(limits["maxSeconds"]),
  };
}

/** The inline skills of a definition: they travel in the file and the form leaves them alone. */
const inlineSkills = (definition: Definition): unknown[] => list(definition["skills"]).filter((one) => record(one)["body"] !== undefined);

/** The definition of a form laid over `base` (what the agent was): a field the form does not edit stays as it was, and an empty field leaves the key out. */
export function definitionOf(form: AgentForm, base: Definition): Definition {
  const keep = (key: string): Definition => (base[key] === undefined ? {} : { [key]: base[key] });
  const referenced = new Map(list(base["skills"]).filter((one) => typeof one !== "string" && record(one)["body"] === undefined).map((one) => [String(record(one)["name"]), one] as const));
  const skills = [...words(form.skills).map((name) => referenced.get(name) ?? { name }), ...inlineSkills(base)];
  const enabled = words(form.tools);
  const tools = { ...record(base["tools"]), ...(enabled.length === 0 ? {} : { enabled }), ...(form.access === "" ? {} : { access: form.access }) };
  if (enabled.length === 0) {
    delete tools["enabled"];
  }
  if (form.access === "") {
    delete tools["access"];
  }
  const limits = { ...record(base["limits"]) };
  for (const [key, text] of [["maxSteps", form.maxSteps], ["maxSeconds", form.maxSeconds]] as const) {
    const number = Number(text);
    if (text.trim() === "") {
      delete limits[key];
    } else {
      limits[key] = number;
    }
  }
  const mcp = words(form.mcp);
  return {
    version: 1,
    agent: form.agent.trim(),
    description: form.description.trim(),
    ...(form.instructions.trim() === "" && base["instructionsFile"] !== undefined ? keep("instructionsFile") : { instructions: form.instructions }),
    ...(form.model.trim() === "" ? {} : { model: form.model.trim() }),
    ...(form.browserProfile.trim() === "" ? {} : { browser_profile: form.browserProfile.trim() }),
    ...keep("reasoning"),
    ...(skills.length === 0 ? {} : { skills }),
    ...(mcp.length === 0 ? {} : { mcp }),
    ...(Object.keys(tools).length === 0 ? {} : { tools }),
    ...(Object.keys(limits).length === 0 ? {} : { limits }),
    ...keep("approvals"),
  };
}

/** A copy of a definition to edit: the same, under a name that is free ("name-copy"). */
export function copyOf(definition: Definition, taken: readonly string[]): Definition {
  const base = String(definition["agent"] ?? "agent");
  let name = `${base}-copy`;
  for (let count = 2; taken.includes(name); count += 1) {
    name = `${base}-copy-${count}`;
  }
  return { ...definition, agent: name };
}

/** What the panel lists: each kind of thing this machine lacks, with its names; none when nothing is missing. */
export function missingLines(missing: AgentMissing): readonly { readonly kind: string; readonly names: readonly string[] }[] {
  return [
    { kind: "Skills", names: missing.skills },
    { kind: "MCP servers", names: missing.mcp },
    { kind: "Tools", names: missing.tools },
  ].filter((line) => line.names.length > 0);
}

/** The text an agent matches in a search: its name, description, origin, model and what it names. */
export const searchTexts = (agent: AgentRow): string[] => [agent.id, agent.name, agent.description, originLabel(agent.origin), agent.model ?? "", ...agent.requires.skills.map((skill) => skill.name), ...agent.requires.mcp, ...agent.requires.tools];
