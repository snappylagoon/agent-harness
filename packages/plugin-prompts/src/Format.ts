import type { IPromptEntry } from "@agent-harness/kernel";

import { AiPromptSchema } from "@agent-harness/core/Prompt";
import type { AiPrompt } from "@agent-harness/core/Prompt";
import { builtinPrompt, isPromptOperation, PROMPT_OPERATIONS } from "./Defaults";

/** A prompt as written: in a file's front matter and body, or inline in the plugin row. */
export interface IPromptSpec {
  readonly description?: string;
  readonly parameters?: readonly { readonly name: string; readonly required?: boolean; readonly description?: string }[];
  readonly template: string;
  /**
   * `true`: the text is meant to have no parameters, so a file that declares none and uses none is accepted where the
   * operation fills required ones. Without it such a file is refused (the operation's values would silently be dropped).
   */
  readonly plain?: boolean;
}

/** A prompt that was not taken, and why. The previous prompt for that operation stays. */
export interface IPromptRefusal {
  readonly operation: string;
  /** The file, or `inline` for the plugin row's option. */
  readonly source: string;
  readonly message: string;
}

/** Raised for something wrong with one prompt; its message says what and is meant to be shown. */
export class PromptRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PromptRefused";
  }
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const KEYS = ["description", "parameters", "plain"];

/** Read one prompt file: YAML front matter (`description`, `parameters`) and the template as the body. */
export function parsePromptFile(text: string): IPromptSpec {
  const found = FRONTMATTER.exec(text);
  if (found === null) {
    return { template: text.trim() };
  }
  let data: unknown;
  try {
    data = Bun.YAML.parse(found[1] ?? "");
  } catch (error) {
    throw new PromptRefused(`the front matter is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (data === null || data === undefined) {
    return { template: (found[2] ?? "").trim() };
  }
  if (typeof data !== "object" || Array.isArray(data)) {
    throw new PromptRefused("the front matter must be a mapping of `description` and `parameters`");
  }
  const record = data as Record<string, unknown>;
  const unknown = Object.keys(record).filter((key) => !KEYS.includes(key));
  if (unknown.length > 0) {
    throw new PromptRefused(`unknown front matter keys: ${unknown.join(", ")} (known: ${KEYS.join(", ")})`);
  }
  if (record["description"] !== undefined && typeof record["description"] !== "string") {
    throw new PromptRefused("`description` must be text");
  }
  if (record["plain"] !== undefined && typeof record["plain"] !== "boolean") {
    throw new PromptRefused("`plain` must be true or false");
  }
  if (record["parameters"] !== undefined && !Array.isArray(record["parameters"])) {
    throw new PromptRefused("`parameters` must be a list of {name, required, description}");
  }
  return {
    template: (found[2] ?? "").trim(),
    ...(record["description"] === undefined ? {} : { description: record["description"] as string }),
    ...(record["plain"] === undefined ? {} : { plain: record["plain"] as boolean }),
    ...(record["parameters"] === undefined ? {} : { parameters: record["parameters"] as NonNullable<IPromptSpec["parameters"]> }),
  };
}

/**
 * Check `spec` as the prompt of `operation` and return what the registry holds. Refused (with a message that says why): an
 * operation that is not one of the nine or has no built-in prompt in this build, a prompt that does not parse (a placeholder
 * not declared, a parameter never used, a duplicate), and parameters that differ from the built-in's. A prompt that declares
 * none is plain text, which the operations accept in any slot, except that one for an operation with required parameters
 * must say `plain: true` when its body uses none of the operation's placeholders: forgetting `parameters:` would silently
 * lose the values the operation fills in.
 */
export function checkPrompt(operation: string, spec: IPromptSpec): IPromptEntry {
  if (!isPromptOperation(operation)) {
    throw new PromptRefused(`"${operation}" is not an operation with a prompt (operations: ${PROMPT_OPERATIONS.join(", ")})`);
  }
  const builtin = builtinPrompt(operation);
  if (builtin === null) {
    throw new PromptRefused(`the operation "${operation}" has no built-in prompt in this build, so there is nothing to replace: nothing was loaded`);
  }
  let prompt: AiPrompt;
  try {
    prompt = AiPromptSchema.parse({
      name: `config.${operation}`,
      description: spec.description ?? "",
      template: spec.template,
      parameters: spec.parameters ?? [],
    });
  } catch (error) {
    const issues = (error as { issues?: readonly { message: string }[] }).issues;
    throw new PromptRefused(issues?.[0]?.message ?? (error instanceof Error ? error.message : String(error)));
  }
  if (prompt.parameters.length === 0 && spec.plain !== true) {
    const required = builtin.parameters.filter((parameter) => parameter.required);
    const used = builtin.parameters.filter((parameter) => mentions(spec.template, parameter.name));
    if (required.length > 0 && used.length === 0) {
      const fills = builtin.parameters.map((parameter) => (parameter.required ? `${parameter.name} (required)` : parameter.name));
      throw new PromptRefused(
        `"${operation}" fills [${fills.join(", ")}], but this prompt declares no parameters and uses none of them, so the operation ` +
          "will not receive them: the file must declare them (front matter parameters) and use them in the body, or say plain: true " +
          "if the text is meant to have none",
      );
    }
  }
  if (prompt.parameters.length > 0) {
    const declared = prompt.parameters.map((parameter) => parameter.name).sort();
    const expected = builtin.parameters.map((parameter) => parameter.name).sort();
    if (declared.join("\u0000") !== expected.join("\u0000")) {
      throw new PromptRefused(`it declares parameters [${declared.join(", ")}] but "${operation}" fills [${expected.join(", ")}]`);
    }
  }
  return { description: prompt.description, template: prompt.template, parameters: prompt.parameters };
}

/** Whether `template` has the placeholder `$name` or `${name}` (a `$` is a literal dollar). */
function mentions(template: string, name: string): boolean {
  const open = template.replace(/$/g, "");
  return new RegExp(`\$(\{${name}\}|${name}(?![A-Za-z0-9_]))`).test(open);
}

function scalar(text: string): string {
  return JSON.stringify(text);
}

/** A prompt as the text of a `config/prompts` file (what a user copies up from `examples/`). */
export function promptFileText(prompt: AiPrompt): string {
  const lines = ["---", `description: ${scalar(prompt.description)}`];
  if (prompt.parameters.length === 0) {
    lines.push("parameters: []");
  } else {
    lines.push("parameters:");
    for (const parameter of prompt.parameters) {
      lines.push(`  - name: ${parameter.name}`, `    required: ${parameter.required}`, `    description: ${scalar(parameter.description)}`);
    }
  }
  lines.push("---", prompt.template, "");
  return lines.join("\n");
}
