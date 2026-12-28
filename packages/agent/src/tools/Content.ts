
import { shown } from "@agent-harness/core/Authoring";

export const MAX_OUTPUT_CHARS = 100_000;

export type McpResultLike = {
  readonly content?: readonly unknown[];
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
};

type Block = { type?: string; [key: string]: unknown };

function approxBytes(data: unknown): number {
  return typeof data === "string" ? Math.floor((data.length * 3) / 4) : 0;
}

function blockText(block: Block): string {
  switch (block.type) {
    case "text":
      return typeof block.text === "string" ? block.text : "";
    case "image":
      return `[image: ${String(block.mimeType)}, about ${approxBytes(block.data)} bytes, not shown]`;
    case "audio":
      return `[audio: ${String(block.mimeType)}, about ${approxBytes(block.data)} bytes, not shown]`;
    case "resource": {
      const resource = (block.resource ?? {}) as Block;
      if (typeof resource.text === "string") {
        return resource.text;
      }
      const mime = typeof resource.mimeType === "string" && resource.mimeType !== "" ? resource.mimeType : "unknown type";
      return `[resource: ${String(resource.uri)}, ${mime}, not shown]`;
    }
    case "resource_link":
      return `[resource link: ${String(block.uri)}]`;
    default:
      return `[${block.type ?? "content"} block, not shown]`;
  }
}

export function resultText(result: McpResultLike, limit: number = MAX_OUTPUT_CHARS): string {
  const blocks = (result.content ?? []) as Block[];
  const parts = blocks.map(blockText);
  if (!blocks.some((block) => block.type === "text") && result.structuredContent !== undefined && result.structuredContent !== null) {
    parts.push(JSON.stringify(result.structuredContent, null, 2));
  }
  const text = parts.filter((part) => part !== "").join("\n");
  return shown(text, limit);
}
