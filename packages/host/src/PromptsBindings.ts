import {
  DEFAULT_USER_PROMPT_POLICY,
  PROMPT_OPERATIONS,
  UserPromptRefused,
  UserPromptStanding,
  buildUserPromptCatalogue,
  builtinPrompt,
  editablePrompts,
  expandUserPrompt,
  fileTextOf,
  isPromptOperation,
  knownPrompt,
  parseUserPromptFile,
  parseUserPromptMarkdown,
  promptSnapshot,
  readOverride,
  refusalOf,
  removeOverride,
  userPromptArgumentHint,
  userPromptDisabledReason,
  writeFileAtomic,
  writeOverride,
} from "@agent-harness/plugin-prompts";

import type { HostPrompts } from "./HostPrompts";

/**
 * The host composition root of the prompts plugin: the one host runtime module
 * that wires the concrete plugin-prompts operations into the narrow
 * {@link HostPrompts} contract.
 */
export const hostPrompts = {
  operations: {
    ids: PROMPT_OPERATIONS,
    builtin: builtinPrompt,
    isOperation: isPromptOperation,
    known: knownPrompt,
    editable: editablePrompts,
    snapshot: promptSnapshot,
    readOverride,
    writeOverride,
    removeOverride,
    refusalOf,
    fileTextOf,
  },
  user: {
    defaultPolicy: DEFAULT_USER_PROMPT_POLICY,
    standing: UserPromptStanding,
    parseFile: parseUserPromptFile,
    parseMarkdown: parseUserPromptMarkdown,
    catalogue: buildUserPromptCatalogue,
    expand: expandUserPrompt,
    argumentHint: userPromptArgumentHint,
    disabledReason: userPromptDisabledReason,
    writeFileAtomic,
    isRefused: (error: unknown): error is Error => error instanceof UserPromptRefused,
  },
} satisfies HostPrompts;
