import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import { checkPromptText, parsePrompt, serializePrompt } from "../features/settings/PromptCommands";
import type { PromptForm } from "../features/settings/PromptCommands";

type Argument = {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
  readonly type: "string" | "number" | "boolean" | "enum" | "session" | "file";
  readonly choices?: readonly string[];
};

export type DemoUserPrompt = {
  readonly name: string;
  readonly description: string;
  readonly arguments?: readonly Argument[];
  readonly argumentHint?: string;
  readonly plugin: string | null;
  readonly origin: "shipped" | "user" | "workspace" | "plugin";
  readonly template: string;
  readonly disabledReason?: "workspace_off";
  readonly standing?: "active" | "shadowed" | "colliding";
  readonly override?: boolean;
};

const text = (name: string, description: string, required = false): Argument => ({ name, description, required, type: "string" });

const SHIPPED: readonly DemoUserPrompt[] = [
  {
    name: "delegate",
    description: "Ask the model to hand a task to a sub-agent",
    arguments: [text("task", "The task to delegate", true)],
    argumentHint: "<task>",
    plugin: "user-prompts-examples",
    origin: "shipped",
    template: "Delegate the following task to the sub-agent that fits it best (use its delegate tool), then report what it found.\n\nTask: $task",
  },
  {
    name: "review",
    description: "Review the changes in the working folder",
    arguments: [text("focus", "What to look at (a file, or a concern such as security)")],
    argumentHint: "[focus]",
    plugin: "user-prompts-examples",
    origin: "shipped",
    template: "Review the changes in the working folder. List the files you looked at, then report bugs, risky changes and missing tests, most serious first. $focus",
  },
  {
    name: "summarize",
    description: "Summarize a file or a folder",
    arguments: [{ name: "path", description: "The file or folder to summarize", required: false, type: "file" }],
    argumentHint: "[path]",
    plugin: "user-prompts-examples",
    origin: "shipped",
    template: "Summarize $path (the working folder when no path is given) in at most ten lines.",
  },
  {
    name: "git:status",
    description: "Say what changed in the working folder",
    plugin: "user-prompts-directory",
    origin: "user",
    template: "Say what changed in the working folder, file by file.",
  },
  {
    name: "triage",
    description: "Triage the open issues of this repository",
    plugin: null,
    origin: "workspace",
    template: "Triage the open issues.",
    disabledReason: "workspace_off",
  },
];

const SEED: readonly DemoUserPrompt[] = [
  {
    name: "release-notes",
    description: "Draft release notes from the commits since the last tag",
    plugin: "user-prompts-directory",
    origin: "user",
    template: "Draft release notes from the commits since the last tag. $ARGUMENTS",
  },
];

const hintOf = (prompt: DemoUserPrompt): string =>
  prompt.argumentHint ?? (prompt.arguments ?? []).map((one) => (one.required ? `<${one.name}>` : `[${one.name}]`)).join(" ");

const promptViewOf = (prompt: DemoUserPrompt, canEdit = false): Record<string, unknown> => {
  const standing = prompt.standing ?? "active";
  const off = prompt.disabledReason ?? (standing === "active" ? null : standing);
  const cut = prompt.name.lastIndexOf(":");
  return {
    id: prompt.origin === "shipped" ? prompt.name : `${prompt.name}@${prompt.origin}`,
    name: prompt.name,
    namespace: cut < 0 ? null : prompt.name.slice(0, cut),
    description: prompt.description,
    arguments: prompt.arguments ?? [],
    argumentHint: hintOf(prompt),
    plugin: prompt.plugin,
    origin: prompt.origin,
    canEdit,
    enabled: off === null,
    disabledReason: off,
    override: prompt.override === true,
    standing,
  };
};

const formOf = (prompt: DemoUserPrompt): PromptForm => ({
  name: prompt.name,
  description: prompt.description,
  argumentHint: prompt.argumentHint ?? "",
  arguments: (prompt.arguments ?? []).map((argument) => ({
    name: argument.name,
    description: argument.description,
    required: argument.required,
    type: argument.type,
    choices: (argument.choices ?? []).join(", "),
  })),
  body: prompt.template,
});

const promptOf = (form: PromptForm): DemoUserPrompt => {
  const body = form.body.trim();
  return {
    name: form.name.trim(),
    description: form.description.trim() === "" ? body.split(/\r?\n/, 1)[0]!.slice(0, 120) : form.description.trim(),
    ...(form.arguments.length === 0
      ? {}
      : {
          arguments: form.arguments.map((argument) => ({
            name: argument.name.trim(),
            description: argument.description.trim(),
            required: argument.required,
            type: argument.type,
            ...(argument.choices.trim() === ""
              ? {}
              : { choices: argument.choices.split(/[,\n]/).map((choice) => choice.trim()).filter((choice) => choice !== "") }),
          })),
        }),
    ...(form.argumentHint.trim() === "" ? {} : { argumentHint: form.argumentHint.trim() }),
    plugin: "user-prompts-directory",
    origin: "user",
    template: body,
  };
};

const expandPrompt = (prompt: DemoUserPrompt, raw: string): string => {
  const trimmed = raw.trim();
  const words = trimmed === "" ? [] : trimmed.split(/\s+/);
  const declared = prompt.arguments ?? [];
  const values: Record<string, string> = {};
  declared.forEach((argument, index) => {
    const given = index === declared.length - 1 ? words.slice(index).join(" ") : words[index];
    if (given !== undefined && given !== "") values[argument.name] = given;
  });
  return prompt.template.replace(/\$(\$|ARGUMENTS|[1-9]|[A-Za-z_][A-Za-z0-9_]*)/g, (whole, token: string) => {
    if (token === "$") return "$";
    if (token === "ARGUMENTS") return trimmed;
    if (/^[1-9]$/.test(token)) return words[Number(token) - 1] ?? "";
    return declared.some((argument) => argument.name === token) ? (values[token] ?? "") : whole;
  });
};

export function createCommandFiles(checkSession?: (sessionId: string) => void): {
  readonly script: Script;
  readonly all: () => readonly DemoUserPrompt[];
  readonly expandInText: (text: string, typedNames?: readonly string[]) => string;
} {
  const own: DemoUserPrompt[] = [...SEED];
  const every = (): readonly DemoUserPrompt[] => [...SHIPPED, ...own];
  const idOf = (prompt: DemoUserPrompt): string => String(promptViewOf(prompt, false)["id"]);
  const find = (id: unknown): DemoUserPrompt => {
    const wanted = String(id).replace(/^[!/]/, "");
    const found = every().find((prompt) => idOf(prompt) === wanted) ?? every().find((prompt) => prompt.name === wanted);
    if (found === undefined) {
      throw fail("user_prompt_not_found", `no prompt !${wanted}`);
    }
    return found;
  };
  const detailOf = (prompt: DemoUserPrompt): Record<string, unknown> => ({
    ...promptViewOf(prompt, own.includes(prompt)),
    template: prompt.template,
    fileText: serializePrompt(formOf(prompt)),
  });

  const read = (text: string): { form: PromptForm } | { problems: string[] } => {
    const check = checkPromptText(text);
    const parsed = parsePrompt(text);
    return check.errors.length > 0 || parsed.form === null ? { problems: [...check.errors] } : { form: parsed.form };
  };
  const refuse = (problems: readonly string[]) =>
    fail("user_prompt_invalid", `the prompt is not valid: ${problems.join(" ")}`, { errors: problems.map((message) => ({ path: "", message })) });
  const taken = (name: string, except?: DemoUserPrompt): boolean => every().some((prompt) => prompt.name === name && prompt !== except);

  const save = (text: string, replacing?: DemoUserPrompt): DemoUserPrompt => {
    const checked = read(text);
    if ("problems" in checked) {
      throw refuse(checked.problems);
    }
    const next = promptOf(checked.form);
    if (taken(next.name, replacing)) {
      throw fail("user_prompt_exists", `a prompt named !${next.name} already exists`);
    }
    if (replacing === undefined) {
      own.push(next);
    } else {
      own[own.indexOf(replacing)] = next;
    }
    return next;
  };

  const editable = (id: unknown): DemoUserPrompt => {
    const found = find(id);
    if (!own.includes(found)) {
      throw fail("user_prompt_read_only", `!${found.name} is not a prompt of your own and cannot be changed: duplicate it to edit`);
    }
    return found;
  };

  const expandInText = (text: string, typedNames: readonly string[] = []): string => {
    const found: { name: string; start: number; end: number }[] = [];
    for (const match of text.matchAll(/\[(?:\\.|[^[\]\r\n])+\]\(prompt:([a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)*)\)|(^|\s)!([a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)*)/g)) {
      const linked = match[1];
      const raw = linked ?? match[3] ?? "";
      const name = raw.replace(/[-_]+$/, "");
      if (name !== "" && !found.some((one) => one.name === name)) {
        const lead = linked !== undefined ? 0 : (match[2]?.length ?? 0);
        const start = (match.index ?? 0) + lead;
        found.push({ name, start, end: (match.index ?? 0) + match[0].length });
      }
    }
    const mentions = found.map((one, idx) => ({ name: one.name, args: text.slice(one.end, found[idx + 1]?.start ?? text.length).trim() }));
    const uniqTyped = [...new Set(typedNames)];
    const wanted = [
      ...uniqTyped.map((name) => ({ name, args: mentions.find((one) => one.name === name)?.args ?? "" })),
      ...mentions.filter((one) => !uniqTyped.includes(one.name)),
    ];
    let out = text;
    for (const { name, args } of wanted.slice(0, 5)) {
      const prompt = every().find((one) => one.name === name && one.disabledReason === undefined && (one.standing ?? "active") === "active");
      if (prompt !== undefined) {
        out += `\n\n[Prompt: ${name}]\n${expandPrompt(prompt, args)}\n[/Prompt]`;
      }
    }
    return out;
  };

  return {
    all: every,
    expandInText,
    script: {
      "user_prompts.list": (params) => {
        if (params.sessionId !== undefined) {
          checkSession?.(String(params.sessionId));
        }
        return { items: every().map((prompt) => promptViewOf(prompt, own.includes(prompt))), nextCursor: null };
      },
      "user_prompts.get": (params) => ({ prompt: detailOf(find(params.promptId)) }),
      "user_prompts.save": (params) => ({ prompt: detailOf(save(params.text, params.promptId === undefined ? undefined : editable(params.promptId))) }),
      "user_prompts.delete": (params) => {
        own.splice(own.indexOf(editable(params.promptId)), 1);
        return {};
      },
      "user_prompts.import": (params) => {
        const checked = read(params.text);
        if ("problems" in checked) {
          return { valid: false, errors: checked.problems.map((message) => ({ path: "", message })), preview: null, exists: false, saved: null };
        }
        const prompt = promptOf(checked.form);
        const exists = taken(prompt.name);
        if (params.save === true && exists) {
          throw fail("user_prompt_exists", `a prompt named !${prompt.name} already exists`);
        }
        const saved = params.save === true ? save(params.text) : null;
        const view = detailOf(prompt);
        return {
          valid: true,
          errors: [],
          preview: {
            name: prompt.name,
            description: prompt.description,
            arguments: prompt.arguments ?? [],
            argumentHint: view["argumentHint"],
            template: prompt.template,
            fileText: view["fileText"],
          },
          exists,
          saved: saved === null ? null : detailOf(saved),
        };
      },
      "user_prompts.export": (params) => {
        const found = find(params.promptId);
        return { text: serializePrompt(formOf(found)), fileName: `${found.name.replaceAll(":", "-")}.md` };
      },
    },
  };
}
