import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useInsertionEffect, useRef, useState } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { assertNever } from "@agent-harness/client-sdk";
import { notifyError, notifyInfo, notifySuccess } from "../../lib/Toast";
import { navigate } from "../../router/Router";
import { SESSIONS_ROUTE } from "../../screens/sessions/paths";
import { FailureKind, OutcomeKind, Stale, deletedSession, failureOf, outcomeOf, staleOf, usageText } from "./RunCommand";
import type { CommandLine, RunResult, Started } from "./RunCommand";
import { beginManualCompaction } from "./CompactingStore";


export const FeedbackKind = { None: "none", Usage: "usage", Problem: "problem" } as const;
export type Feedback =
  | { readonly kind: typeof FeedbackKind.None }
  | { readonly kind: typeof FeedbackKind.Usage; readonly text: string }
  | { readonly kind: typeof FeedbackKind.Problem; readonly title: string; readonly message: string };
export const NO_FEEDBACK: Feedback = { kind: FeedbackKind.None };

export const ConfirmKind = { Closed: "closed", Asking: "asking" } as const;
export type Confirm = { readonly kind: typeof ConfirmKind.Closed } | { readonly kind: typeof ConfirmKind.Asking; readonly line: CommandLine; readonly answer: (confirmed: boolean) => void };

export const RunEnd = { Done: "done", Keep: "keep", CommandFailed: "commandFailed" } as const;
export type RunEnd = (typeof RunEnd)[keyof typeof RunEnd];

export type RunCommandOptions = {
  readonly sessionId: string | null;
  readonly onStarted: (started: Started) => void;
  readonly perform: (action: string, args: Readonly<Record<string, unknown>>) => Promise<void>;
};

export function useRunCommand({ sessionId, onStarted, perform }: RunCommandOptions) {
  const client = useClient();
  const queries = useQueryClient();
  const [feedback, setFeedback] = useState<Feedback>(NO_FEEDBACK);
  const [confirm, setConfirm] = useState<Confirm>({ kind: ConfirmKind.Closed });

  const refresh = useCallback(
    async (effects: readonly string[]): Promise<void> => {
      const work = staleOf(effects).map((scope) => {
        switch (scope) {
          case Stale.Sessions:
            return Promise.all([
              queries.invalidateQueries({ queryKey: keys.sessions.all }),
              queries.invalidateQueries({ queryKey: keys.tree.all }),
            ]);
          case Stale.Approvals:
            return queries.invalidateQueries({ queryKey: keys.approvals.all });
          case Stale.Memory:
            return queries.invalidateQueries({ queryKey: keys.memory.all });
          case Stale.Files:
            return queries.invalidateQueries({ queryKey: keys.files.all });
          case Stale.Usage:
            return queries.invalidateQueries({ queryKey: keys.usage.all });
          default:
            return assertNever(scope, "stale scope");
        }
      });
      await Promise.all(work);
    },
    [queries],
  );

  const open = useRef<((confirmed: boolean) => void) | null>(null);
  const abandon = useRef<(() => void) | null>(null);
  // Only a real unmount declines an open question. An insertion effect is not torn down when the chat is merely hidden.
  useInsertionEffect(
    () => () => {
      abandon.current?.();
    },
    [],
  );

  const ask = useCallback((line: CommandLine): Promise<boolean> => {
    open.current?.(false);
    return new Promise((resolve) => {
      const answer = (confirmed: boolean): void => {
        if (open.current !== answer) {
          return;
        }
        open.current = null;
        abandon.current = null;
        setConfirm((current) => (current.kind === ConfirmKind.Asking && current.answer === answer ? { kind: ConfirmKind.Closed } : current));
        resolve(confirmed);
      };
      open.current = answer;
      abandon.current = () => resolve(false);
      setConfirm({ kind: ConfirmKind.Asking, line, answer });
    });
  }, []);

  const runLine = useCallback(
    async (line: CommandLine, confirmed = false): Promise<RunEnd> => {
      setFeedback(NO_FEEDBACK);
      const stopCompacting = sessionId !== null && line.name === "compact" ? beginManualCompaction(sessionId) : null;
      let result: RunResult;
      try {
        result = await client.commands.run({ ...(sessionId === null ? {} : { sessionId }), command: line.name, arguments: line.arguments, ...(confirmed ? { confirmed: true } : {}) });
      } catch (error) {
        stopCompacting?.();
        const failure = failureOf(error, line);
        switch (failure.kind) {
          case FailureKind.Confirm:
            if (confirmed) {
              notifyError(error);
              return RunEnd.Keep;
            }
            return (await ask(line)) ? runLine(line, true) : RunEnd.Keep;
          case FailureKind.Usage:
            setFeedback({ kind: FeedbackKind.Usage, text: usageText(line, failure) });
            return RunEnd.Keep;
          case FailureKind.Refused:
            setFeedback({ kind: FeedbackKind.Problem, title: `/${line.name} did not run`, message: failure.message });
            return RunEnd.Keep;
          case FailureKind.Failed:
            notifyError(failure.error);
            return RunEnd.Keep;
          default:
            return assertNever(failure, "command failure");
        }
      }
      const outcome = outcomeOf(result);
      switch (outcome.kind) {
        case OutcomeKind.Started:
          stopCompacting?.();
          onStarted(outcome);
          return RunEnd.Done;
        case OutcomeKind.Notice:
          try {
            await refresh(outcome.effects);
          } finally {
            stopCompacting?.();
          }
          if (!outcome.ok) {
            setFeedback({ kind: FeedbackKind.Problem, title: `/${line.name} did not run`, message: outcome.message });
            return RunEnd.Keep;
          }
          notifySuccess(outcome.message);
          if (deletedSession(outcome.effects)) {
            navigate(SESSIONS_ROUTE);
          }
          return RunEnd.Done;
        case OutcomeKind.Client:
          stopCompacting?.();
          await perform(outcome.action, outcome.arguments);
          return RunEnd.Done;
        default:
          stopCompacting?.();
          return assertNever(outcome, "command outcome");
      }
    },
    [client, sessionId, ask, refresh, onStarted, perform],
  );

  const run = useCallback(
    async (line: CommandLine, confirmed = false): Promise<RunEnd> => {
      try {
        return await runLine(line, confirmed);
      } catch (error) {
        notifyError(error);
        return RunEnd.CommandFailed;
      }
    },
    [runLine],
  );

  return { run, feedback, clearFeedback: () => setFeedback(NO_FEEDBACK), confirm };
}
