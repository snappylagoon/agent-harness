import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import { checkPromptText, parsePrompt, serializePrompt } from "../features/settings/PromptCommands";
import type { PromptForm } from "../features/settings/PromptCommands";
import type { Command } from "./Commands";

// The prompt commands of the person's own folder in the demo world (docs/COMMANDS.md, "Command files"): `commands.get`, `commands.save`, `commands.delete`,
// `commands.import` and `commands.export`, with no host behind it. The commands live in memory, so a save or a delete shows in the next `commands.list`
// (the list itself is in `Commands.ts`, which reads `own()` after the static ones). The checks are the app's own live check (`PromptCommands.ts`) put to the
// use of a host: the same rules as the engine's file reader, not its code.

export type CommandFilesHooks = {
  /** The commands that are not the person's: a built-in, a plugin's example, a working folder's. */
  readonly fixed: () => readonly Command[];
  /** A command as the list shows it. */
  readonly view: (command: Command, canEdit: boolean) => Record<string, unknown>;
};

/** The demo user's own prompts: one the demo has always had, which the Prompts tab can edit. */
const SEED: readonly Command[] = [
  { name: "release-notes", description: "Draft release notes from the commits since the last tag", kind: "prompt", plugin: "commands-directory", origin: "user", requires: "run", access: "write", template: "Draft release notes from the commits since the last tag. $ARGUMENTS" },
];

const formOf = (command: Command): PromptForm => ({
  name: command.name,
  description: command.description,
  argumentHint: command.argumentHint ?? "",
  arguments: (command.arguments ?? []).map((argument) => ({ name: argument.name, description: argument.description, required: argument.required, type: argument.type, choices: (argument.choices ?? []).join(", ") })),
  body: command.template ?? "",
});

const commandOf = (form: PromptForm): Command => {
  const body = form.body.trim();
  return {
    name: form.name.trim(),
    description: form.description.trim() === "" ? body.split(/\r?\n/, 1)[0]!.slice(0, 120) : form.description.trim(),
    kind: "prompt",
    ...(form.arguments.length === 0
      ? {}
      : {
          arguments: form.arguments.map((argument) => ({
            name: argument.name.trim(),
            description: argument.description.trim(),
            required: argument.required,
            type: argument.type,
            ...(argument.choices.trim() === "" ? {} : { choices: argument.choices.split(/[,\n]/).map((choice) => choice.trim()).filter((choice) => choice !== "") }),
          })),
        }),
    ...(form.argumentHint.trim() === "" ? {} : { argumentHint: form.argumentHint.trim() }),
    plugin: "commands-directory",
    origin: "user",
    requires: "run",
    access: "write",
    template: body,
  };
};

export function createCommandFiles(hooks: CommandFilesHooks): { readonly script: Script; readonly own: () => readonly Command[] } {
  const own: Command[] = [...SEED];
  const every = (): readonly Command[] => [...hooks.fixed(), ...own];
  const idOf = (command: Command): string => String(hooks.view(command, false)["id"]);
  const find = (id: unknown): Command => {
    const wanted = String(id).replace(/^\//, "");
    const found = every().find((command) => idOf(command) === wanted) ?? every().find((command) => command.name === wanted);
    if (found === undefined) {
      throw fail("command_not_found", `no command /${wanted}`);
    }
    return found;
  };
  const detailOf = (command: Command): Record<string, unknown> => ({ ...hooks.view(command, own.includes(command)), template: command.template ?? "", fileText: command.kind === "prompt" ? serializePrompt(formOf(command)) : "" });

  /** The form of a file the host would take, or the refusal with every reason. */
  const read = (text: string): { form: PromptForm } | { problems: string[] } => {
    const check = checkPromptText(text);
    const parsed = parsePrompt(text);
    return check.errors.length > 0 || parsed.form === null ? { problems: [...check.errors] } : { form: parsed.form };
  };
  const refuse = (problems: readonly string[]) => fail("command_invalid", `the prompt is not valid: ${problems.join(" ")}`, { errors: problems.map((message) => ({ path: "", message })) });
  const taken = (name: string, except?: Command): boolean => every().some((command) => command.name === name && command !== except);

  const save = (text: string, replacing?: Command): Command => {
    const checked = read(text);
    if ("problems" in checked) {
      throw refuse(checked.problems);
    }
    const next = commandOf(checked.form);
    if (taken(next.name, replacing)) {
      throw fail("command_exists", `a command named /${next.name} already exists`);
    }
    if (replacing === undefined) {
      own.push(next);
    } else {
      own[own.indexOf(replacing)] = next;
    }
    return next;
  };

  const editable = (id: unknown): Command => {
    const found = find(id);
    if (!own.includes(found)) {
      throw fail("command_read_only", `/${found.name} is not a prompt of your own and cannot be changed: duplicate it to edit`);
    }
    return found;
  };

  return {
    own: () => own,
    script: {
      "commands.get": (params) => ({ command: detailOf(find(params.commandId)) }),
      "commands.save": (params) => ({ command: detailOf(save(params.text, params.commandId === undefined ? undefined : editable(params.commandId))) }),
      "commands.delete": (params) => {
        own.splice(own.indexOf(editable(params.commandId)), 1);
        return {};
      },
      "commands.import": (params) => {
        const checked = read(params.text);
        if ("problems" in checked) {
          return { valid: false, errors: checked.problems.map((message) => ({ path: "", message })), preview: null, exists: false, saved: null };
        }
        const command = commandOf(checked.form);
        const exists = taken(command.name);
        if (params.save === true && exists) {
          throw fail("command_exists", `a command named /${command.name} already exists`);
        }
        const saved = params.save === true ? save(params.text) : null;
        const view = detailOf(command);
        return {
          valid: true,
          errors: [],
          preview: { name: command.name, description: command.description, arguments: command.arguments ?? [], argumentHint: view["argumentHint"], template: command.template ?? "", fileText: view["fileText"] },
          exists,
          saved: saved === null ? null : detailOf(saved),
        };
      },
      "commands.export": (params) => {
        const found = find(params.commandId);
        return { text: found.kind === "prompt" ? serializePrompt(formOf(found)) : "", fileName: `${found.name}.md` };
      },
    },
  };
}
