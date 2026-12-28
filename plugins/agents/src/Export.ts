import { AgentScope, agentToYaml, checkAgent } from "@agent-harness/plugin-sdk";
import type { AgentDefinition, AgentFileError, AgentInlineSkill, AgentSkillEntry } from "@agent-harness/plugin-sdk";
import { zipSync } from "fflate";

export interface IInlineSkillSource {
  readonly description: string;
  readonly body: string;
  readonly files: Readonly<Record<string, string>>;
  readonly markdown?: string;
}

export interface IAgentExportOptions {
  readonly includeSkills?: boolean;
  readonly skill?: (name: string) => IInlineSkillSource | undefined;
}

export interface IAgentExported {
  readonly yaml: string;
  readonly inlined: readonly string[];
  readonly omitted: readonly { readonly name: string; readonly reason: string }[];
}

export function redactSecretReferences(text: string): string {
  return text.replace(/secret:(?:file|db):[^\s"'`)\]>,;]*[^\s"'`)\]>,;.]/g, (reference) => {
    const last = reference.split(/[:/\\]/).filter((part) => part !== "").at(-1) ?? "SECRET";
    const name = last.replace(/^\.+/, "").replace(/\.[A-Za-z0-9]+$/, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
    return `secret:env:${name === "" ? "SECRET" : name}`;
  });
}

const problem = (errors: readonly AgentFileError[]): string => errors.map((error) => (error.path === "" ? error.message : `${error.path}: ${error.message}`)).join("; ");

export function inlineSkillOf(name: string, source: IInlineSkillSource): { readonly ok: true; readonly skill: AgentInlineSkill } | { readonly ok: false; readonly reason: string } {
  const files = Object.fromEntries(Object.entries(source.files).map(([path, text]) => [path, redactSecretReferences(text)]));
  const inline: AgentInlineSkill = {
    name,
    description: redactSecretReferences(source.description).trim() === "" ? name : redactSecretReferences(source.description),
    body: redactSecretReferences(source.body),
    ...(Object.keys(files).length === 0 ? {} : { files }),
  };
  const checked = checkAgent({ agent: "skill-check", description: "x", instructions: "x", version: 1, skills: [inline] }, AgentScope.User);
  return checked.ok ? { ok: true, skill: inline } : { ok: false, reason: problem(checked.errors) };
}

export type SkillExportFormat = "zip" | "inline";

export interface ISkillExported {
  readonly format: SkillExportFormat;
  readonly fileName: string;
  readonly text: string | null;
  readonly data: Uint8Array | null;
}

function skillMarkdownOf(name: string, source: IInlineSkillSource): string {
  const body = source.body.endsWith("\n") ? source.body : `${source.body}\n`;
  return ["---", `name: ${name}`, `description: ${JSON.stringify(source.description.replace(/\s+/g, " ").trim())}`, "---", body].join("\n");
}

export function exportSkill(name: string, source: IInlineSkillSource, format: SkillExportFormat): ISkillExported {
  if (format === "inline") {
    const made = inlineSkillOf(name, source);
    if (!made.ok) {
      throw new Error(`the skill cannot be exported inline: ${made.reason}`);
    }
    return { format, fileName: `${name}.skill.yaml`, text: Bun.YAML.stringify([made.skill], null, 2), data: null };
  }
  const encode = (text: string): Uint8Array => new TextEncoder().encode(redactSecretReferences(text));
  const entries: Record<string, Uint8Array> = { [`${name}/SKILL.md`]: encode(source.markdown ?? skillMarkdownOf(name, source)) };
  for (const [path, text] of Object.entries(source.files)) {
    entries[`${name}/${path}`] = encode(text);
  }
  return { format, fileName: `${name}.zip`, text: null, data: zipSync(entries) };
}

export function exportAgent(definition: AgentDefinition, options: IAgentExportOptions = {}): IAgentExported {
  const inlined: string[] = [];
  const omitted: { name: string; reason: string }[] = [];
  const entries: AgentSkillEntry[] = [];
  for (const entry of definition.skills ?? []) {
    const reference = typeof entry === "string" ? { name: entry } : entry;
    if ("body" in reference || options.includeSkills !== true) {
      entries.push(entry);
      continue;
    }
    const source = options.skill?.(reference.name);
    if (source === undefined) {
      omitted.push({ name: reference.name, reason: "not on this host" });
      entries.push(entry);
      continue;
    }
    const made = inlineSkillOf(reference.name, source);
    if (made.ok) {
      inlined.push(reference.name);
      entries.push(made.skill);
    } else {
      omitted.push({ name: reference.name, reason: made.reason });
      entries.push(entry);
    }
  }
  const out = checkAgent(entries.length === 0 ? definition : { ...definition, skills: entries }, AgentScope.User);
  if (!out.ok) {
    throw new Error(`the agent cannot be exported: ${problem(out.errors)}`);
  }
  return { yaml: agentToYaml(out.definition), inlined, omitted };
}
