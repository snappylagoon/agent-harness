import { getScriptToolsBindings, MAX_EXPOSED_NAME } from "./HostBindings";
import type { IAiToolRuntime } from "@agent-harness/plugin-sdk";
export { MAX_EXPOSED_NAME } from "./HostBindings";

import { executeTool } from "./Execute";
import type { IExecuteDeps } from "./Execute";
import { isOffered } from "./Lifecycle";
import type { IToolListing } from "./Scopes";
import { lifecycleOf } from "./State";



export interface IExposureWhere {
  readonly projectRoot: string | null;
  readonly cwd: string | null;
}

export function buildScriptTurnTools(listing: IToolListing, deps: IExecuteDeps, where: IExposureWhere): IAiToolRuntime | undefined {
  const { AiOwnTools, AiToolAccess, AiToolErrorKind, AiToolSpecSchema, AiToolUnion, HostedTool, aiToolError, SCRIPT_TOOL_PREFIX } = getScriptToolsBindings();
  const tools: IAiToolRuntime[] = [];
  for (const entry of listing.tools) {
    if (entry.tool === null || !isOffered(lifecycleOf(entry)) || entry.name.length > MAX_EXPOSED_NAME) {
      continue;
    }
    const { manifest } = entry.tool;
    const spec = AiToolSpecSchema.parse({
      tool: { name: `${SCRIPT_TOOL_PREFIX}${entry.name}`, description: manifest.description, inputSchema: manifest.args_schema },
      access: manifest.permissions.access === "write" ? AiToolAccess.Write : AiToolAccess.Read,
      timeoutSeconds: manifest.timeout_seconds + 5,
    });
    tools.push(
      new HostedTool(spec, async (input, _caller, call) => {
        const result = await executeTool(deps, entry, input, { ...where, signal: call.signal });
        return result.ok ? result.text : aiToolError(AiToolErrorKind.Target, "script_failed", result.text, false);
      }),
    );
  }
  return tools.length === 0 ? undefined : new AiOwnTools(null, [new AiToolUnion(tools)]);
}
