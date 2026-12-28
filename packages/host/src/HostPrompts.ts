import type * as Prompts from "@agent-harness/plugin-prompts";

/**
 * Narrow host-owned capability over the prompts plugin: the operation prompt
 * catalogue and override-file operations, and the user prompt catalogue,
 * parsing and template rendering. The composition root wires the concrete
 * plugin values, so host modules never import plugin-prompts.
 */
export type HostUserPromptStanding = (typeof Prompts.UserPromptStanding)[keyof typeof Prompts.UserPromptStanding];

export type HostPrompts = {
  readonly operations: {
    readonly ids: typeof Prompts.PROMPT_OPERATIONS;
    readonly builtin: typeof Prompts.builtinPrompt;
    readonly isOperation: typeof Prompts.isPromptOperation;
    readonly known: typeof Prompts.knownPrompt;
    readonly editable: typeof Prompts.editablePrompts;
    readonly snapshot: typeof Prompts.promptSnapshot;
    readonly readOverride: typeof Prompts.readOverride;
    readonly writeOverride: typeof Prompts.writeOverride;
    readonly removeOverride: typeof Prompts.removeOverride;
    readonly refusalOf: typeof Prompts.refusalOf;
    readonly fileTextOf: typeof Prompts.fileTextOf;
  };
  readonly user: {
    readonly defaultPolicy: typeof Prompts.DEFAULT_USER_PROMPT_POLICY;
    readonly standing: typeof Prompts.UserPromptStanding;
    readonly parseFile: typeof Prompts.parseUserPromptFile;
    readonly parseMarkdown: typeof Prompts.parseUserPromptMarkdown;
    readonly catalogue: typeof Prompts.buildUserPromptCatalogue;
    readonly expand: typeof Prompts.expandUserPrompt;
    readonly argumentHint: typeof Prompts.userPromptArgumentHint;
    readonly disabledReason: typeof Prompts.userPromptDisabledReason;
    readonly writeFileAtomic: typeof Prompts.writeFileAtomic;
    readonly isRefused: (error: unknown) => error is Error;
  };
};
