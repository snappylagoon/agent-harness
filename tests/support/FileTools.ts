import { BuiltinTool, FILE_TOOLS } from "@agent-harness/agent/tools/BuiltinNames";

/** The file tools and `http_get`: what a test of them asks for by name (the `tools` option), as they are not served by default (`bash` is). */
export const FILES: readonly BuiltinTool[] = [...FILE_TOOLS, BuiltinTool.HttpGet];
