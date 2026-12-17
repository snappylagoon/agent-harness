import { AiOwnTools, AiToolAccess, AiToolErrorKind, AiToolSpecSchema, AiToolUnion, HostedTool, aiToolError } from "@agent-harness/agent";
import type { IAiToolRuntime } from "@agent-harness/agent";
import { SCRIPT_TOOL_PREFIX } from "@agent-harness/core";

import { executeTool } from "./Execute";
import type { IExecuteDeps } from "./Execute";
import { isOffered } from "./Lifecycle";
import type { IToolListing } from "./Scopes";
import { lifecycleOf } from "./State";

/**
 * The native tools of the script tools: every ACTIVE tool of a listing is offered as `script___<name>`, with its own description and its `args_schema` as the input
 * schema, and the access its manifest says. A call runs through `executeTool`, the path of `tool_run` (state, hash, ajv, trust). The listing is read again at every
 * turn start (docs/SCRIPT_TOOLS.md), so a tool written, changed, disabled or deleted shows at the next turn.
 */

/** A tool name is at most 64 characters on the wire, the prefix included. */
export const MAX_EXPOSED_NAME = 64 - SCRIPT_TOOL_PREFIX.length;

export interface IExposureWhere {
  readonly projectRoot: string | null;
  readonly cwd: string | null;
}

/** The runtime of the offered tools; undefined when no tool is offered. */
export function buildScriptTurnTools(listing: IToolListing, deps: IExecuteDeps, where: IExposureWhere): IAiToolRuntime | undefined {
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
  // the person made these tools: offered whatever the agent's enabled list says (a hosted tool alone is listed only when that list names it, and the list of an agent does not name a tool made later)
  return tools.length === 0 ? undefined : new AiOwnTools(null, [new AiToolUnion(tools)]);
}
