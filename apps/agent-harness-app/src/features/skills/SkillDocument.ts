import { parseYaml, toYaml } from "../../lib/Yaml";
import { SKILL_NAME_RULE } from "../settings/Skills";


/** The three fields the form edits. Every other front matter key and the files stay as they are. */
export type SkillForm = {
  readonly name: string;
  readonly description: string;
  readonly body: string;
};

export type ParsedSkillDocument = {
  readonly form: SkillForm | null;
  readonly errors: readonly string[];
};

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;
const PARTS = /^(---\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))([\s\S]*)$/;
const eolOf = (text: string): string => (text.includes("\r\n") ? "\r\n" : "\n");
const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** The form fields and the parse errors of one SKILL.md draft. A draft that is not valid front matter has no form. */
export function parseSkillDocument(text: string): ParsedSkillDocument {
  const found = FRONT_MATTER.exec(text);
  let data: Record<string, unknown> = {};
  if (found !== null) {
    let parsed: unknown;
    try {
      parsed = parseYaml(found[1] ?? "");
    } catch (error) {
      return { form: null, errors: [`The front matter is not valid YAML: ${reason(error)}`] };
    }
    const map = record(parsed);
    if (parsed !== null && parsed !== undefined && map === null) {
      return { form: null, errors: ["The front matter is a mapping of fields."] };
    }
    data = map ?? {};
  }
  const errors: string[] = [];
  const stringOf = (key: string): string => {
    const value = data[key];
    if (value === undefined || value === null) {
      return "";
    }
    if (typeof value !== "string") {
      errors.push(`${key} is a string.`);
      return "";
    }
    return value;
  };
  const name = stringOf("name");
  const description = stringOf("description");
  const rest = found === null ? text : (found[2] ?? "");
  const body = found === null ? rest : rest.replace(/^\r?\n/, "");
  return { form: { name, description, body }, errors };
}

/** Save-time checks before the host sees the skill: the same name, description and body rules as a new skill. */
export function checkSkillDocument(text: string, taken: readonly string[] = [], originalName?: string): readonly string[] {
  const parsed = parseSkillDocument(text);
  if (parsed.form === null) {
    return parsed.errors;
  }
  const errors = [...parsed.errors];
  const name = parsed.form.name.trim();
  if (name === "") {
    errors.push("Give the skill a name.");
  } else if (!SKILL_NAME_RULE.test(name)) {
    errors.push(`"${name}" is not a skill name: lowercase words joined by single hyphens.`);
  } else if (taken.some((other) => other === name && other !== originalName)) {
    errors.push(`A skill named $${name} already exists.`);
  }
  if (parsed.form.description.trim() === "") {
    errors.push("Give the skill a one-line description.");
  }
  if (parsed.form.body.trim() === "") {
    errors.push("The instructions of the skill are empty.");
  }
  return errors;
}

function isKeyLine(line: string, key: string): boolean {
  const first = line.charCodeAt(0);
  if (first === 32 || first === 9) {
    return false;
  }
  const at = line.indexOf(":");
  return at > 0 && line.slice(0, at).trim() === key;
}

function setFrontMatterField(text: string, key: string, value: string): string {
  const eol = eolOf(text);
  const linesOfValue = toYaml({ [key]: value }).replace(/\r?\n$/, "").split(/\r?\n/);
  const parts = PARTS.exec(text);
  if (parts === null) {
    const body = text;
    const front = linesOfValue.join(eol);
    return `---${eol}${front}${eol}---${eol}${eol}${body}`;
  }
  const inner = parts[2] ?? "";
  const lines = inner === "" ? [] : inner.split(/\r?\n/);
  const start = lines.findIndex((line) => isKeyLine(line, key));
  if (start < 0) {
    lines.push(...linesOfValue);
  } else {
    let end = start + 1;
    while (end < lines.length) {
      const line = lines[end]!;
      if (line.trim() === "") {
        const next = lines.slice(end + 1).find((one) => one.trim() !== "");
        if (next !== undefined && /^[ \t]/.test(next)) {
          end += 1;
          continue;
        }
        break;
      }
      if (/^[ \t]/.test(line)) {
        end += 1;
        continue;
      }
      break;
    }
    lines.splice(start, end - start, ...linesOfValue);
  }
  return `${parts[1]}${lines.join(eol)}${parts[3]}${parts[4]}`;
}

function setSkillBody(text: string, body: string): string {
  const parts = PARTS.exec(text);
  if (parts === null) {
    return body;
  }
  const eol = eolOf(text);
  const closing = /(?:\r?\n)$/.test(parts[3] ?? "") ? (parts[3] ?? "") : `${parts[3] ?? ""}${eol}`;
  const rest = parts[4] ?? "";
  const separator = /^\r?\n/.exec(rest)?.[0] ?? "";
  return `${parts[1] ?? ""}${parts[2] ?? ""}${closing}${separator}${body}`;
}

/** Change one or more form fields in the raw SKILL.md, keeping the other front matter keys and the body as written. */
export function updateSkillDocument(text: string, patch: Partial<SkillForm>): string {
  let next = text;
  if (patch.name !== undefined) {
    next = setFrontMatterField(next, "name", patch.name);
  }
  if (patch.description !== undefined) {
    next = setFrontMatterField(next, "description", patch.description);
  }
  if (patch.body !== undefined) {
    next = setSkillBody(next, patch.body);
  }
  return next;
}

/** The name the draft writes in its front matter: the destination of the skill a save writes. */
export function skillDocumentName(text: string): string {
  return parseSkillDocument(text).form?.name.trim() ?? "";
}
