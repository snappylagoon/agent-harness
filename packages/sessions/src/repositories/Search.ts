import type { AiMessage } from "@agent-harness/core/Authoring";
import type { Visibility } from "../Access";
import type { TurnEdgeKind } from "../records";

export type HistoryScan = {
  readonly visible: Visibility;
  readonly sessionTypes: readonly string[] | null;
  readonly labels: Readonly<Record<string, readonly string[]>> | null;
  readonly since: Date | null;
  readonly until: Date | null;
  readonly timeline: "active" | "all";
  readonly edge: TurnEdgeKind | null;
  readonly excludeSessionIds?: readonly string[] | null;
  readonly limit: number;
};

export type HistoryCandidates = Omit<HistoryScan, "visible" | "limit">;

export type HistoryEdgeRow = {
  readonly sessionId: string;
  readonly turnId: string;
  readonly position: number;
  readonly edge: TurnEdgeKind;
  readonly role: string;
  readonly messageId: string;
  readonly message: AiMessage | null;
  readonly at: Date | null;
};

export type HistorySummaryRow = {
  readonly sessionId: string;
  readonly turnId: string;
  readonly position: number;
  readonly summaryId: string;
  readonly timelineId: string;
  readonly content: string;
  readonly at: Date | null;
};

export type HistoryFileUnitRow = {
  readonly sessionId: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly unitId: string;
  readonly unitIndex: number;
  readonly kind: string;
  readonly label: string;
  readonly text: string;
  readonly at: Date | null;
};

export interface ISessionSearchRepository {
  edges(tenant: string, scan: HistoryScan): Promise<readonly HistoryEdgeRow[]>;

  summaries(tenant: string, scan: HistoryScan): Promise<readonly HistorySummaryRow[]>;

  fileUnits(tenant: string, scan: HistoryScan): Promise<readonly HistoryFileUnitRow[]>;
}
