
import { assertNever } from "@agent-harness/protocol/Never";
import { TextSourceKind } from "@agent-harness/protocol/TextSourceKind";
import { chunkText } from "./Chunking";
import type { ChunkOptions } from "./Chunking";
import { AiFileMedium } from "./Media";
import { AiFileSchema, aiBytesSize, aiFileMedium } from "./Messages";
import type { AiFile, AiMessage } from "./Messages";
import { accepts, maxItems, mediaLimitViolation, mediaLimits } from "./models/Capabilities";
import type { AiModelCapabilities } from "./models/Capabilities";

export const EmbeddingSkipReason = {
  UnsupportedMedia: "unsupported_media",
  OverLimit: "over_limit",
  NoBytes: "no_bytes",
  EmptyText: "empty_text",
  SkillBody: "skill_body",
  PromptExpansion: "prompt_expansion",
  CommandExpansion: "command_expansion",
  Reasoning: "reasoning",
  ToolUse: "tool_use",
  ToolResult: "tool_result",
  UnsupportedPart: "unsupported_part",
} as const;
export type EmbeddingSkipReason = (typeof EmbeddingSkipReason)[keyof typeof EmbeddingSkipReason];

export type EmbeddingInput = {
  readonly input: string | AiFile;
  readonly medium: AiFileMedium;
  readonly partIndex: number;
  readonly chunkIndex: number;
  readonly chunkCount: number;
  readonly hard: boolean;
};

export type SkippedPart = {
  readonly partIndex: number;
  readonly kind: string;
  readonly reason: EmbeddingSkipReason;
  readonly medium?: AiFileMedium;
};

export type EmbeddingInputs = {
  readonly inputs: readonly EmbeddingInput[];
  readonly skipped: readonly SkippedPart[];
};

export function aiFileWithBytes(file: AiFile, data: Uint8Array): AiFile {
  return AiFileSchema.parse({ mediaType: file.mediaType, name: file.name, source: { kind: "bytes", data } });
}

export function embeddingInputsOf(
  message: AiMessage,
  capabilities: AiModelCapabilities,
  options: Omit<ChunkOptions, "windowTokens"> & {
    readonly stored?: ReadonlyMap<string, number>;
  } = {},
): EmbeddingInputs {
  const { stored, ...chunking } = options;
  const inputs: EmbeddingInput[] = [];
  const skipped: SkippedPart[] = [];
  const maxChars = capabilities.input.limits.text?.maxChars;
  const chunkOptions: ChunkOptions = {
    ...chunking,
    windowTokens: capabilities.input.maxTokens,
    ...(maxChars === undefined ? {} : { maxChars }),
  };
  let images = 0;

  const addText = (text: string, partIndex: number, kind: string): void => {
    if (text.trim().length === 0) {
      skipped.push({ partIndex, kind, reason: EmbeddingSkipReason.EmptyText });
      return;
    }
    const { chunks } = chunkText(text, chunkOptions);
    for (const chunk of chunks) {
      inputs.push({
        input: chunk.text,
        medium: AiFileMedium.Text,
        partIndex,
        chunkIndex: chunk.index,
        chunkCount: chunks.length,
        hard: chunk.hard,
      });
    }
  };

  message.content.forEach((part, partIndex) => {
    switch (part.kind) {
      case "text":
        if (part.source !== undefined && part.source.kind !== TextSourceKind.CommandLine) {
          const reason =
            part.source.kind === TextSourceKind.Command
              ? EmbeddingSkipReason.CommandExpansion
              : part.source.kind === TextSourceKind.Prompt
                ? EmbeddingSkipReason.PromptExpansion
                : EmbeddingSkipReason.SkillBody;
          skipped.push({ partIndex, kind: part.kind, reason });
        } else {
          addText(part.text, partIndex, part.kind);
        }
        return;
      case "reasoning":
        skipped.push({ partIndex, kind: part.kind, reason: EmbeddingSkipReason.Reasoning });
        return;
      case "tool_use":
        skipped.push({ partIndex, kind: part.kind, reason: EmbeddingSkipReason.ToolUse });
        return;
      case "tool_result":
        skipped.push({ partIndex, kind: part.kind, reason: EmbeddingSkipReason.ToolResult });
        return;
      case "file": {
        const medium = aiFileMedium(part);
        const size =
          part.source.kind === "bytes" ? aiBytesSize(part.source) : part.source.kind === "stored_file" ? (stored?.get(part.source.fileId) ?? null) : null;
        if (medium !== AiFileMedium.Text && medium !== AiFileMedium.Image) {
          skipped.push({ partIndex, kind: part.kind, reason: EmbeddingSkipReason.UnsupportedMedia, medium });
        } else if (!accepts(capabilities, medium)) {
          skipped.push({ partIndex, kind: part.kind, reason: EmbeddingSkipReason.UnsupportedMedia, medium });
        } else if (size === null || (medium === AiFileMedium.Text && part.source.kind !== "bytes")) {
          skipped.push({ partIndex, kind: part.kind, reason: EmbeddingSkipReason.NoBytes, medium });
        } else if (medium === AiFileMedium.Text && part.source.kind === "bytes") {
          addText(new TextDecoder("utf-8").decode(part.source.data), partIndex, part.kind);
        } else {
          const limits = mediaLimits(capabilities, medium);
          const bytes = size;
          const formatRefused = limits?.formats !== undefined && !limits.formats.includes(part.mediaType);
          const sizeRefused = mediaLimitViolation(limits, { mediaType: part.mediaType, bytes }) !== null;
          const items = maxItems(limits);
          if (formatRefused) {
            skipped.push({ partIndex, kind: part.kind, reason: EmbeddingSkipReason.UnsupportedMedia, medium });
          } else if (sizeRefused || (items !== undefined && images >= items)) {
            skipped.push({ partIndex, kind: part.kind, reason: EmbeddingSkipReason.OverLimit, medium });
          } else {
            images += 1;
            inputs.push({ input: part, medium, partIndex, chunkIndex: 0, chunkCount: 1, hard: false });
          }
        }
        return;
      }
      case "embedding":
      case "cache_point":
      case "extension":
        skipped.push({ partIndex, kind: part.kind, reason: EmbeddingSkipReason.UnsupportedPart });
        return;
      default:
        assertNever(part, "content part");
    }
  });
  return { inputs, skipped };
}
