import { boxKey, readBox, writeBox } from "../../modules/ComposerApi";
import { navigate } from "../../router/Router";
import { LayoutScopeKind } from "../layout/Constants";
import { newSessionPath } from "../navigation/Routes";

/** How the text meets the draft already there: after a blank line (a prompt), or after one space (an inline reference). */
export const HandoffJoin = { Paragraph: "paragraph", Space: "space" } as const;
export type HandoffJoin = (typeof HandoffJoin)[keyof typeof HandoffJoin];

const joined = (draft: string, text: string, join: HandoffJoin): string => {
  if (draft.trim() === "") return text;
  if (join === HandoffJoin.Paragraph) return `${draft}\n\n${text}`;
  return /\s$/.test(draft) ? `${draft}${text}` : `${draft} ${text}`;
};

/**
 * Put a prompt in the chat composer draft. A person reads it and sends it: nothing is sent here.
 * A focused session gets the text added to its own draft; without one, the new session draft of the project opens with it.
 */
export function handOffToChat(prompt: string, scope: { readonly projectId: string; readonly sessionId?: string | undefined }, options: { readonly join?: HandoffJoin } = {}): void {
  const key = boxKey(scope.sessionId);
  const current = readBox(key);
  writeBox(key, { draft: joined(current.draft, prompt, options.join ?? HandoffJoin.Paragraph), files: current.files });
  if (scope.sessionId === undefined) navigate(newSessionPath({ kind: LayoutScopeKind.Project, id: scope.projectId }));
}
