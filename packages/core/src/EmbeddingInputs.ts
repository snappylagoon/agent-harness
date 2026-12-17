/**
 * What of a message can be embedded, as inputs for `client.embed`.
 *
 * Pure, no I/O. Text parts (and text files with bytes) are chunked to the model's window; an image with bytes is one input
 * when the model's capabilities list the medium and its image limits, when set, allow it. Everything else is skipped and
 * the skip is recorded with its reason, never raised: a message with a tool call and a picture is still a message to
 * index. Each input names the part it came from and its chunk, so a caller can store one vector per (part, chunk).
 *
 * Every input is one vector: the inputs are never merged into one, whatever the model's `mixedInputs`, and how many go
 * in one call (`inputsPerCall`) is the caller's batching, not this function's.
 */

import { assertNever } from "@agent-harness/protocol/Never";
import { TextSourceKind } from "@agent-harness/protocol/TextSourceKind";
import { chunkText } from "./Chunking";
import type { ChunkOptions } from "./Chunking";
import { AiFileMedium } from "./Media";
import { AiFileSchema, aiBytesSize, aiFileMedium } from "./Messages";
import type { AiFile, AiMessage } from "./Messages";
import { accepts, maxItems, mediaLimitViolation, mediaLimits } from "./models/Capabilities";
import type { AiModelCapabilities } from "./models/Capabilities";

/**
 * Why a part was not embedded. Wire values: snake_case. `unsupported_media` is a medium, or an image format, the model
 * does not take; `over_limit` is a file of a medium it takes that is above a limit that is set (`maxBytes`, or more
 * than `maxItems` images in the message).
 */
export const EmbeddingSkipReason = {
  UnsupportedMedia: "unsupported_media",
  OverLimit: "over_limit",
  NoBytes: "no_bytes",
  EmptyText: "empty_text",
  /** A skill body the host added (a text part with a `source`): not what was said, so it is not indexed. */
  SkillBody: "skill_body",
  /** A prompt command's expansion: the typed line next to it is what is indexed. */
  CommandExpansion: "command_expansion",
  Reasoning: "reasoning",
  ToolUse: "tool_use",
  ToolResult: "tool_result",
  UnsupportedPart: "unsupported_part",
} as const;
export type EmbeddingSkipReason = (typeof EmbeddingSkipReason)[keyof typeof EmbeddingSkipReason];

/** One thing to embed: a chunk of a text part, or one image. */
export type EmbeddingInput = {
  readonly input: string | AiFile;
  /** `text` for a string, otherwise the file's medium (`image`). */
  readonly medium: AiFileMedium;
  readonly partIndex: number;
  /** 0 for a file, and for a text that fit whole. */
  readonly chunkIndex: number;
  /** Chunks of this part. */
  readonly chunkCount: number;
  /** Whether this chunk holds a run that was cut by code points. */
  readonly hard: boolean;
};

export type SkippedPart = {
  readonly partIndex: number;
  /** The part's `kind`. */
  readonly kind: string;
  readonly reason: EmbeddingSkipReason;
  /** The medium, for a file. */
  readonly medium?: AiFileMedium;
};

export type EmbeddingInputs = {
  readonly inputs: readonly EmbeddingInput[];
  readonly skipped: readonly SkippedPart[];
};

/** A file with its bytes in hand: the same file, its source the inline bytes (for a caller that fetched a stored file). */
export function aiFileWithBytes(file: AiFile, data: Uint8Array): AiFile {
  return AiFileSchema.parse({ mediaType: file.mediaType, name: file.name, source: { kind: "bytes", data } });
}

/** The parts of `message` as embedding inputs for a model with `capabilities`. */
export function embeddingInputsOf(
  message: AiMessage,
  capabilities: AiModelCapabilities,
  options: Omit<ChunkOptions, "windowTokens"> & {
    /** The size of each stored file a part may reference, by file id: one not in it has no bytes to embed (gone, or not this session's). */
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
          skipped.push({ partIndex, kind: part.kind, reason: part.source.kind === TextSourceKind.Command ? EmbeddingSkipReason.CommandExpansion : EmbeddingSkipReason.SkillBody });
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
          // a stored text file is not embedded here: its text is not read while the owner is planned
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
