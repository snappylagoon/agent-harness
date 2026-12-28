import { client, domain, text } from "./Builtin";
import { ClientAction } from "./ClientActions";

const subagents = client(ClientAction.OpenSubagents, { description: "Show the sub-agents of this conversation" });

export default domain("commands-debug", {
  subagents,
  delegates: subagents,
  skills: client(ClientAction.OpenSkills, { description: "List the skills" }),
  tools: client(ClientAction.OpenTools, { description: "List the tools" }),
  plugins: client(ClientAction.OpenPlugins, { description: "List the mounted plugins" }),
  trace: client(ClientAction.OpenTrace, { description: "Open the trace of the last turn" }),
  doctor: client(ClientAction.OpenDoctor, { description: "Check the configuration" }),
  explain: client(ClientAction.ExplainSetting, { description: "Explain where a setting comes from", arguments: [text("key", "The setting key, for example queue.maxDepth", true)] }),
});
