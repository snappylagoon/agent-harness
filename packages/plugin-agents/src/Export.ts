import { AgentScope, agentToYaml, checkAgent } from "@agent-harness/core";
import { zipSync } from "fflate";

import type { AgentDefinition, AgentFileError, AgentInlineSkill, AgentSkillEntry } from "@agent-harness/core";

/** What a skill of the host gives to be inlined: its text and its text files. Never a folder, a path or a source. */
export interface IInlineSkillSource {
  readonly description: string;
  readonly body: string;
  readonly files: Readonly<Record<string, string>>;
  /** The `SKILL.md` as written, when the skill has a folder: a zip keeps it as it is. Without it the file is made from the description and the body. */
  readonly markdown?: string;
}

export interface IAgentExportOptions {
  /** Inline the skills named by reference (`skills` of the file) that `skill` can give, within the inline skill caps. */
  readonly includeSkills?: boolean;
  /** The skill of this name on the host, or undefined. */
  readonly skill?: (name: string) => IInlineSkillSource | undefined;
}

export interface IAgentExported {
  /** The text of the `.agent.yaml` to share. */
  readonly yaml: string;
  /** The skills that travel inside the file. */
  readonly inlined: readonly string[];
  /** The skills that stayed references although inlining was asked, and why. */
  readonly omitted: readonly { readonly name: string; readonly reason: string }[];
}

/**
 * Machine-specific secret references (`secret:file:...`, `secret:db:...`) in a text become a placeholder name the person who imports can set
 * (`secret:env:NAME`, the name taken from the last part of the reference). A reference by `env` is already a name and stays.
 */
export function redactSecretReferences(text: string): string {
  return text.replace(/secret:(?:file|db):[^\s"'`)\]>,;]*[^\s"'`)\]>,;.]/g, (reference) => {
    const last = reference.split(/[:/\\]/).filter((part) => part !== "").at(-1) ?? "SECRET";
    const name = last.replace(/^\.+/, "").replace(/\.[A-Za-z0-9]+$/, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();
    return `secret:env:${name === "" ? "SECRET" : name}`;
  });
}

const problem = (errors: readonly AgentFileError[]): string => errors.map((error) => (error.path === "" ? error.message : `${error.path}: ${error.message}`)).join("; ");

/** One skill as it travels inside an agent file: its machine-specific secret references are placeholder names, and it fits the inline skill caps, or `reason` says why not. */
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
  /** The inline form: YAML to paste under `skills:` of an agent file. Null for a zip. */
  readonly text: string | null;
  /** The zip (`<name>/SKILL.md` and its files). Null for the inline form. */
  readonly data: Uint8Array | null;
}

/** The `SKILL.md` of a skill that has none on disk: a front matter of its name and description, then the body. */
function skillMarkdownOf(name: string, source: IInlineSkillSource): string {
  const body = source.body.endsWith("\n") ? source.body : `${source.body}\n`;
  return ["---", `name: ${name}`, `description: ${JSON.stringify(source.description.replace(/\s+/g, " ").trim())}`, "---", body].join("\n");
}

/**
 * A skill to share: as a zip of its folder (`<name>/SKILL.md` and the text files it attaches, with machine-specific secret references turned into placeholder
 * names, as the agent export does), or in the inline form an agent file carries. A skill that does not fit the inline caps cannot be exported inline (throws, naming why).
 */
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

/**
 * The text of an agent file to share (what `agents.export` gives). A definition holds no command, path or secret value (the loader refuses them), so
 * the file is the definition as it is; with `includeSkills`, each skill named by reference that the host has is written inline, with its machine-specific
 * secret references turned into placeholder names. A skill that does not fit the caps (or is not valid inline) stays a reference and is named in `omitted`.
 */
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
