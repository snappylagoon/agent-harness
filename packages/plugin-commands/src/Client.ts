import { TEST_CHAT_MESSAGES_COMMAND } from "@agent-harness/core/Commands";
import { choice, client, domain, text } from "./Builtin";
import { ClientAction } from "./ClientActions";

/** Plugin `commands-client`: the client commands about the app itself: /help /theme /sidebar /version /search. */
export default domain("commands-client", {
  help: client(ClientAction.ShowHelp, { description: "List the commands", arguments: [text("name", "A command to explain")] }),
  theme: client(ClientAction.SetTheme, { description: "Change the theme", arguments: [choice("mode", "light, dark or system", ["light", "dark", "system"])] }),
  sidebar: client(ClientAction.ToggleSidebar, { description: "Show or hide the sidebar" }),
  [TEST_CHAT_MESSAGES_COMMAND]: client(ClientAction.TestChatMessages, { description: "Show Markdown and rich-block test messages in this chat" }),
  version: client(ClientAction.ShowVersion, { description: "Show the app and engine versions" }),
  search: client(ClientAction.OpenSearch, { description: "Search the history", arguments: [text("query", "What to look for")] }),
});
