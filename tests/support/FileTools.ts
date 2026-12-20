import { BuiltinTool, FILE_TOOLS } from "@agent-harness/agent/tools/BuiltinNames";

export const FILES: readonly BuiltinTool[] = [...FILE_TOOLS, BuiltinTool.HttpGet];
