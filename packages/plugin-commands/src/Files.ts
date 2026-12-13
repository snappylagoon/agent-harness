import { CommandAccess } from "@agent-harness/kernel";

import { action, callerOf, client, domain, done, hostOf, refused } from "./Builtin";
import { ClientAction } from "./ClientActions";

/** Plugin `commands-files`: the client commands /attach /files /workspace, and /pwd (an action: it answers with the path). */
export default domain("commands-files", {
  attach: client(ClientAction.AttachFiles, { description: "Attach files to the next message" }),
  files: client(ClientAction.OpenFiles, { description: "Show the files attached to this conversation" }),
  workspace: client(ClientAction.OpenWorkspace, { description: "Open the working folder of this conversation" }),
  pwd: action(CommandAccess.Read, { description: "Show the working folder of this conversation" }, async (_values, context) => {
    const found = await hostOf(context).sessionWorkspace({ caller: callerOf(context), sessionId: context.sessionId });
    return found.path === null ? refused("This conversation has no working folder.") : done(found.path);
  }),
});
