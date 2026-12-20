import type { AiAgentConfig, AiAgentResponse, AiTurnNote } from "@agent-harness/agent";
import type { Session, SessionAgent, SessionConfig, SessionRuntime, SessionTurn } from "../records";
import type { SessionEnv } from "./Support";
import type { TurnRequest } from "./TurnRequest";

export interface TurnWorkflowInput {
  readonly instructions?: string;
  readonly note?: AiTurnNote;
}

export interface TurnWorkflow {
  readonly recordInputBeforePrepare?: true;
  readonly binding?: SessionAgent | null;
  readonly config?: SessionConfig;
  readonly runtime?: SessionRuntime;
  readonly settings?: AiAgentConfig | null;
  prepare(signal: AbortSignal, cancel: () => void): Promise<TurnWorkflowInput | null>;
  finish(response: AiAgentResponse | null): Promise<void>;
}

export type TurnWorkflowFor = (input: {
  readonly env: SessionEnv;
  readonly session: Session;
  readonly turn: SessionTurn;
  readonly request: TurnRequest;
  readonly config: SessionConfig;
}) => Promise<TurnWorkflow | null>;
