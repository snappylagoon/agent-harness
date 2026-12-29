import type { AiTurnSummary } from "@agent-harness/core/Authoring";
import type { CompactionMemory } from "../../operations/CompactionCall";

/** What storage holds for one turn: its summary, when it has one, and whether its memories are still to be extracted. */
export type StoredTurnSummary = {
  /** null: the row has no summary. */
  readonly content: string | null;
  /** null: the summary covers the whole turn. */
  readonly throughMessageId: string | null;
};

export type TurnSummaryToSave = {
  readonly turnId: string;
  readonly content: string;
  readonly producedBy: string;
  readonly throughMessageId: string | null;
  readonly tokenCount: number;
  readonly replacedTokenCount: number;
  /** undefined: the call did not ask for memories. */
  readonly memories?: AiTurnSummary["memories"];
};

export type CompactBlockToSave = {
  readonly content: string;
  /** Oldest first. */
  readonly coveredTurnIds: readonly string[];
  /** Set when the newest covered turn is not covered whole: its last covered message. */
  readonly throughMessageId: string | null;
  readonly producedBy: string;
  readonly tokenCount: number;
  readonly replacedTokenCount: number;
  readonly skills: readonly string[];
};

/**
 * The session's side of compaction. A run without a session has none: turns are then read from the transcript,
 * turn summaries stay in its records and there are no memories.
 */
export interface IAiCompactionHost {
  /** The turn of each stored message of the history. */
  readonly turns: ReadonlyMap<string, string>;
  turnSummaries(turnIds: readonly string[]): Promise<ReadonlyMap<string, StoredTurnSummary>>;
  /** The active memories that came from these turns. */
  memoriesOf(turnIds: readonly string[]): Promise<readonly CompactionMemory[]>;
  /** False when memory is off, the turn is already extracted or its after-turn job still runs. */
  extractsMemories(turnId: string): Promise<boolean>;
  saveTurnSummary(summary: TurnSummaryToSave): Promise<void>;
  /** The id of the stored block, or null when it is not kept. */
  saveBlock(block: CompactBlockToSave): Promise<string | null>;
}
