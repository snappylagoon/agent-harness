import type { MethodResult } from "@agent-harness/client-sdk";

import { effortLabel } from "../chat/Models";
import { originLabel, missingText } from "../chat/AgentPicker";


export type AgentRow = MethodResult<"agents.list">["items"][number];
export type AgentMissing = AgentRow["missing"];
export type Definition = Record<string, unknown>;

export { originLabel, missingText };

export type AgentForm = {
  agent: string;
  description: string;
  instructions: string;
  personality: string;
  model: string;
  reasoning: string;
  browserProfile: string;
  skills: string;
  mcp: string;
  tools: string;
  access: string;
  maxSteps: string;
  maxSeconds: string;
};

export const REASONING_CHOICES: readonly { readonly value: string; readonly label: string }[] = [
  { value: "", label: "Not set (the session's own)" },
  ...["off", "minimal", "low", "medium", "high", "xhigh", "max"].map((value) => ({ value, label: effortLabel(value) })),
];

export const ACCESS_CHOICES: readonly { readonly value: string; readonly label: string }[] = [
  { value: "", label: "Not narrowed" },
  { value: "read", label: "Read only" },
  { value: "write", label: "Read and write" },
  { value: "delete", label: "Read, write and delete" },
];

const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const words = (text: string): string[] => text.split(/[\s,]+/).filter((word) => word !== "");

export const NEW_DEFINITION: Definition = { version: 1, agent: "", description: "", instructions: "" };

export function formOf(definition: Definition): AgentForm {
  const tools = record(definition["tools"]);
  const limits = record(definition["limits"]);
  return {
    agent: String(definition["agent"] ?? ""),
    description: String(definition["description"] ?? ""),
    instructions: String(definition["instructions"] ?? ""),
    personality: String(definition["personality"] ?? ""),
    model: String(definition["model"] ?? ""),
    reasoning: String(definition["reasoning"] ?? ""),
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

const inlineSkills = (definition: Definition): unknown[] => list(definition["skills"]).filter((one) => record(one)["body"] !== undefined);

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
    ...(form.personality === "" ? {} : { personality: form.personality }),
    ...(form.model.trim() === "" ? {} : { model: form.model.trim() }),
    ...(form.browserProfile.trim() === "" ? {} : { browser_profile: form.browserProfile.trim() }),
    ...(form.reasoning === "" ? {} : { reasoning: form.reasoning }),
    ...(skills.length === 0 ? {} : { skills }),
    ...(mcp.length === 0 ? {} : { mcp }),
    ...(Object.keys(tools).length === 0 ? {} : { tools }),
    ...(Object.keys(limits).length === 0 ? {} : { limits }),
    ...keep("approvals"),
  };
}

export function copyOf(definition: Definition, taken: readonly string[]): Definition {
  const base = String(definition["agent"] ?? "agent");
  let name = `${base}-copy`;
  for (let count = 2; taken.includes(name); count += 1) {
    name = `${base}-copy-${count}`;
  }
  return { ...definition, agent: name };
}

export function missingLines(missing: AgentMissing): readonly { readonly kind: string; readonly names: readonly string[] }[] {
  return [
    { kind: "Skills", names: missing.skills },
    { kind: "MCP servers", names: missing.mcp },
    { kind: "Tools", names: missing.tools },
  ].filter((line) => line.names.length > 0);
}

export const searchTexts = (agent: AgentRow): string[] => [agent.id, agent.name, agent.description, originLabel(agent.origin), agent.model ?? "", ...agent.requires.skills.map((skill) => skill.name), ...agent.requires.mcp, ...agent.requires.tools];
