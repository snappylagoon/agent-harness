import type { IAiCompactionHost, StoredTurnSummary } from "@agent-harness/agent";
import type { SessionJournal } from "./SessionJournal";
import { TurnCursorKind } from "./records/Summary";
import { FactsJobState, factsJobs } from "./services/SessionFactsJob";

export type SessionCompactionDeps = {
  readonly sessionId: string;
  /** The turn of each message of the history. */
  readonly turns: ReadonlyMap<string, string>;
  /** Whether this session extracts memories. */
  readonly memory: boolean;
  /** Runs work on a journal of the session: the turn's own, or one of a unit of its own. */
  journal<T>(work: (journal: SessionJournal) => Promise<T>): Promise<T>;
};

/** The session's side of compaction: what is stored for its turns, and what a pass keeps. */
export function sessionCompactionHost(deps: SessionCompactionDeps): IAiCompactionHost {
  const rowsOf = async (turnIds: readonly string[]) =>
    await deps.journal((journal) => journal.reading(async (uow) => await uow.summaries.turnSummariesFor(turnIds)));
  return {
    turns: deps.turns,
    async turnSummaries(turnIds) {
      return new Map<string, StoredTurnSummary>(
        (await rowsOf(turnIds)).map((row) => [row.turnId, { content: row.content === "" ? null : row.content, throughMessageId: row.throughMessageId }]),
      );
    },
    async memoriesOf(turnIds) {
      const memories = await deps.journal((journal) => journal.compactionMemories(turnIds));
      return memories.map((memory) => ({ kind: memory.kind, statement: memory.statement, createdAt: memory.createdAt }));
    },
    async extractsMemories(turnId) {
      // The after-turn job still runs: the pass asks for the summary only and does not wait.
      if (!deps.memory || factsJobs.stateOf(deps.sessionId, turnId) !== FactsJobState.Idle) {
        return false;
      }
      const [row] = await rowsOf([turnId]);
      return row?.extracted?.kind !== TurnCursorKind.Turn;
    },
    async saveTurnSummary({ turnId, memories, throughMessageId, ...summary }) {
      const through =
        throughMessageId === null ? { kind: TurnCursorKind.Turn } : { kind: TurnCursorKind.Message, messageId: throughMessageId };
      await deps.journal((journal) =>
        journal.recordTurnSummary({
          turnId,
          summary: { ...summary, throughMessageId },
          ...(memories === undefined ? {} : { extraction: { through, memories } }),
        }),
      );
    },
    async saveBlock(block) {
      return await deps.journal((journal) => journal.recordCompactBlock(block));
    },
  };
}
