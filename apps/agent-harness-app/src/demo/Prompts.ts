import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import { checkPrompt, splitPrompt } from "../features/settings/Prompts";
import type { PromptCard, PromptDetail, PromptParameter } from "../features/settings/Prompts";
import { DEMO_PROMPT_IDS } from "../lib/Wire";
import type { DemoVersions } from "./Versions";


const PROMPT_NOT_FOUND = "prompt_not_found";
const PROMPT_INVALID = "prompt_invalid";

const param = (name: string, required: boolean, description: string): PromptParameter => ({ name, required, description });

const BUILTIN: Readonly<Record<string, PromptCard>> = {
  [DEMO_PROMPT_IDS.title]: {
    description: "Name the request a conversation is about",
    template: "You name conversations by what the person asks for.\nGive a title of at most $max_words words, in Title Case.$language_rule",
    parameters: [param("max_words", true, "the most words the answer may have"), param("language_rule", false, "a sentence that asks for a language")],
  },
  [DEMO_PROMPT_IDS.summarize]: {
    description: "Write the checkpoint that replaces the earlier part of a conversation",
    template: "You write the checkpoint that replaces the earlier part of a conversation.\nAim for about $target_tokens tokens.",
    parameters: [param("target_tokens", true, "the size to aim for")],
  },
  [DEMO_PROMPT_IDS.decide]: {
    description: "Decide what happens next in a turn",
    template: "Decide the next step.\nOne of: $choices.",
    parameters: [param("choices", true, "the steps it may choose from")],
  },
  [DEMO_PROMPT_IDS.memoryResolve]: {
    description: "Decide whether a new fact replaces, joins or is dropped for a known one",
    template: "Compare the new fact with the known one.\nAnswer with one of: $outcomes.",
    parameters: [param("outcomes", true, "the answers it may give")],
  },
};

const fileOf = (card: PromptCard): string =>
  `---\ndescription: "${card.description}"\nparameters:\n${card.parameters.map((one) => `  - name: ${one.name}\n    required: ${one.required}\n    description: "${one.description}"\n`).join("")}---\n${card.template}`;

const BROKEN = fileOf(BUILTIN[DEMO_PROMPT_IDS.decide]!).replace("$choices.", "$choices, $limit.");

type State = { text: string | null; refused: string | null };

export function createPrompts(versions: DemoVersions): Script {
  const states = new Map<string, State>(Object.keys(BUILTIN).map((id) => [id, { text: null, refused: null }]));
  states.set(DEMO_PROMPT_IDS.decide, { text: BROKEN, refused: "Used but not declared: $limit." });
  const known = (id: string): PromptCard => BUILTIN[id] ?? (() => { throw fail(PROMPT_NOT_FOUND, `There is no prompt ${id}`); })();
  const detail = (id: string): PromptDetail => {
    const builtin = known(id);
    const state = states.get(id)!;
    const own = state.text !== null && state.refused === null ? splitPrompt(state.text) : null;
    const current: PromptCard = own === null ? builtin : { ...builtin, description: /^description:\s*"?(.*?)"?\s*$/m.exec(state.text!)?.[1] ?? builtin.description, template: own.body };
    return { id, builtin, current, overridden: own !== null, fileText: state.text ?? fileOf(builtin), refused: state.refused, version: versions.latest("prompt", id) ?? 0 };
  };
  return {
    "prompts.list": () => ({
      items: Object.keys(BUILTIN).map((id) => {
        const one = detail(id);
        return { id, description: one.current.description, parameters: one.builtin.parameters, overridden: one.overridden, refused: one.refused, version: one.version };
      }),
      nextCursor: null,
    }),
    "prompts.get": (params) => detail((params as { id: string }).id),
    "prompts.set": (params) => {
      const { id, text } = params as { id: string; text: string };
      const problems = checkPrompt(text, known(id).parameters.map((one) => one.name));
      if (problems.length > 0) {
        throw fail(PROMPT_INVALID, problems.join(" "));
      }
      states.set(id, { text, refused: null });
      const version = versions.record("prompt", id, { fileText: text });
      return { ...detail(id), version };
    },
    "prompts.reset": (params) => {
      const { id } = params as { id: string };
      known(id);
      states.set(id, { text: null, refused: null });
      const version = versions.record("prompt", id, null);
      return { ...detail(id), version };
    },
  };
}
