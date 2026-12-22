import { boxKey, readBox, writeBox } from "../../modules/ComposerApi";
import { navigate } from "../../router/Router";
import { LayoutScopeKind } from "../layout/Constants";
import { newSessionPath } from "../navigation/Routes";

/**
 * Put a prompt in the chat composer draft. A person reads it and sends it: nothing is sent here.
 * A focused session gets the text added to its own draft; without one, the new session draft of the project opens with it.
 */
export function handOffToChat(prompt: string, scope: { readonly projectId: string; readonly sessionId?: string | undefined }): void {
  const key = boxKey(scope.sessionId);
  const current = readBox(key);
  writeBox(key, { draft: current.draft.trim() === "" ? prompt : `${current.draft}\n\n${prompt}`, files: current.files });
  if (scope.sessionId === undefined) navigate(newSessionPath({ kind: LayoutScopeKind.Project, id: scope.projectId }));
}
