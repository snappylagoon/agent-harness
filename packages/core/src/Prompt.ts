import { z } from "zod";

import { repr } from "./Base";

/**
 * `AiPrompt`: authored, parameterised text. Not part of a call; every layer renders from one.
 *
 * Template syntax is Python's `string.Template`: `$name` or `${name}`, with `$$` for a literal dollar. Chosen over
 * `{}` formatting because prompts are full of JSON examples, and braces stay literal here.
 */

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

// string.Template's pattern: escaped `$$`, named `$name`, braced `${name}`, or an invalid `$` (the empty alternative).
const PLACEHOLDER = /\$(?:(?<escaped>\$)|(?<named>[_a-z][_a-z0-9]*)|\{(?<braced>[_a-z][_a-z0-9]*)\}|(?<invalid>))/gi;

/** The render inputs do not match the prompt's declared interface. */
export class AiPromptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiPromptError";
  }
}

function isValidTemplate(template: string): boolean {
  return [...template.matchAll(PLACEHOLDER)].every((match) => match.groups?.invalid === undefined);
}

function identifiersOf(template: string): Set<string> {
  const found = new Set<string>();
  for (const match of template.matchAll(PLACEHOLDER)) {
    const name = match.groups?.named ?? match.groups?.braced;
    if (name !== undefined) {
      found.add(name);
    }
  }
  return found;
}

function substitute(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(PLACEHOLDER, (...args: unknown[]): string => {
    const groups = args[args.length - 1] as Record<string, string | undefined>;
    if (groups.escaped !== undefined) {
      return "$";
    }
    const name = groups.named ?? groups.braced;
    if (name === undefined) {
      throw new AiPromptError("template has a malformed placeholder");
    }
    return values[name] ?? "";
  });
}

/** One declared input a prompt interpolates. */
export const AiPromptParameterSchema = z
  .strictObject({
    name: z.string(),
    required: z.boolean().default(true),
    description: z.string().default(""),
  })
  .superRefine((parameter, ctx) => {
    if (!IDENTIFIER.test(parameter.name)) {
      ctx.addIssue({ code: "custom", message: `parameter name ${repr(parameter.name)} must be an identifier` });
    }
  })
  .readonly();
export type AiPromptParameter = z.infer<typeof AiPromptParameterSchema>;

/**
 * A template plus a declared interface, so two prompts declaring the same parameters are interchangeable in a slot. The
 * declaration is the contract: every placeholder is declared and every declared parameter is used.
 */
export const AiPromptSchema = z
  .strictObject({
    name: z.string().min(1),
    description: z.string().default(""),
    template: z.string(),
    parameters: z
      .array(AiPromptParameterSchema)
      .readonly()
      .default(() => []),
  })
  .superRefine((prompt, ctx) => {
    const fail = (message: string): void => {
      ctx.addIssue({ code: "custom", message: `prompt ${repr(prompt.name)}: ${message}` });
    };
    if (!isValidTemplate(prompt.template)) {
      fail("template has a malformed placeholder");
      return;
    }
    const declared = prompt.parameters.map((parameter) => parameter.name);
    if (declared.length !== new Set(declared).size) {
      fail("parameter names must be unique");
      return;
    }
    const used = identifiersOf(prompt.template);
    const undeclared = [...used].filter((name) => !declared.includes(name)).sort();
    if (undeclared.length > 0) {
      fail(`placeholders not declared as parameters: ${repr(undeclared)}`);
      return;
    }
    const unused = declared.filter((name) => !used.has(name)).sort();
    if (unused.length > 0) {
      fail(`parameters never used by the template: ${repr(unused)}`);
    }
  })
  .readonly();
export type AiPrompt = z.infer<typeof AiPromptSchema>;

/**
 * Interpolate `inputs`. Unknown names and missing required ones are refused; a missing optional parameter renders as the
 * empty string.
 */
export function renderPrompt(prompt: AiPrompt, inputs: Readonly<Record<string, string>> = {}): string {
  const declared = new Map(prompt.parameters.map((parameter) => [parameter.name, parameter]));
  const unknown = Object.keys(inputs)
    .filter((name) => !declared.has(name))
    .sort();
  if (unknown.length > 0) {
    throw new AiPromptError(`prompt ${repr(prompt.name)}: unknown inputs ${repr(unknown)}`);
  }
  const missing = [...declared.values()]
    .filter((parameter) => parameter.required && !(parameter.name in inputs))
    .map((parameter) => parameter.name);
  if (missing.length > 0) {
    throw new AiPromptError(`prompt ${repr(prompt.name)}: missing required inputs ${repr(missing)}`);
  }
  const values: Record<string, string> = {};
  for (const name of declared.keys()) {
    values[name] = inputs[name] ?? "";
  }
  return substitute(prompt.template, values);
}
