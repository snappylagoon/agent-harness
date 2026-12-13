import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { assertNever } from "@agent-harness/client-sdk";
import { notifyError, notifyInfo, notifySuccess } from "../../lib/Toast";
import { navigate } from "../../router/Router";
import { SESSIONS_ROUTE } from "../../screens/sessions/paths";
import { FailureKind, OutcomeKind, Stale, deletedSession, failureOf, outcomeOf, staleOf, usageText } from "./RunCommand";
import type { CommandLine, RunResult, Started } from "./RunCommand";

// Running a command line from the composer (`commands.run`), the answer carried out by an exhaustive switch (RunCommand.ts holds the pure parts).
// What the person sees besides the toasts is `feedback` under the box: the usage when the arguments are wrong, the words of an action that failed.
// The confirmation of a command that asks first is a state of its own: closed, or asking (with the line and the way back to the run).

export const FeedbackKind = { None: "none", Usage: "usage", Problem: "problem" } as const;
export type Feedback =
  | { readonly kind: typeof FeedbackKind.None }
  | { readonly kind: typeof FeedbackKind.Usage; readonly text: string }
  | { readonly kind: typeof FeedbackKind.Problem; readonly title: string; readonly message: string };
export const NO_FEEDBACK: Feedback = { kind: FeedbackKind.None };

export const ConfirmKind = { Closed: "closed", Asking: "asking" } as const;
export type Confirm = { readonly kind: typeof ConfirmKind.Closed } | { readonly kind: typeof ConfirmKind.Asking; readonly line: CommandLine; readonly answer: (confirmed: boolean) => void };

/**
 * How a run ended, for the composer: the message is done with (`Done`), stays in the box (`Keep`), goes as an ordinary message (`SendAsTyped`), or
 * the run itself broke after the engine answered (`CommandFailed`: the error is already a notice; the draft stays like `Keep`).
 */
export const RunEnd = { Done: "done", Keep: "keep", SendAsTyped: "sendAsTyped", CommandFailed: "commandFailed" } as const;
export type RunEnd = (typeof RunEnd)[keyof typeof RunEnd];

export type RunCommandOptions = {
  readonly sessionId: string;
  /** A prompt command started a turn or queued behind the running one: the chat's own send path follows it. */
  readonly onStarted: (started: Started) => void;
  /** A `client` command: do what the app is asked. */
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
            return queries.invalidateQueries({ queryKey: keys.sessions.all });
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

  // The question open now, if any: a new question, and leaving the page, answer it as cancelled so no run waits for ever.
  const open = useRef<((confirmed: boolean) => void) | null>(null);
  useEffect(
    () => () => {
      open.current?.(false);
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
        setConfirm((current) => (current.kind === ConfirmKind.Asking && current.answer === answer ? { kind: ConfirmKind.Closed } : current));
        resolve(confirmed);
      };
      open.current = answer;
      setConfirm({ kind: ConfirmKind.Asking, line, answer });
    });
  }, []);

  const runLine = useCallback(
    async (line: CommandLine, confirmed = false): Promise<RunEnd> => {
      setFeedback(NO_FEEDBACK);
      let result: RunResult;
      try {
        result = await client.commands.run({ sessionId, command: line.name, arguments: line.arguments, ...(confirmed ? { confirmed: true } : {}) });
      } catch (error) {
        const failure = failureOf(error, line);
        switch (failure.kind) {
          case FailureKind.Confirm:
            // Refused again after the person said yes: the engine's word stands.
            if (confirmed) {
              notifyError(error);
              return RunEnd.Keep;
            }
            return (await ask(line)) ? runLine(line, true) : RunEnd.Keep;
          case FailureKind.SendAsTyped:
            if (failure.notice !== null) {
              notifyInfo(failure.notice);
            }
            return RunEnd.SendAsTyped;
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
          onStarted(outcome);
          return RunEnd.Done;
        case OutcomeKind.Notice:
          await refresh(outcome.effects);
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
          await perform(outcome.action, outcome.arguments);
          return RunEnd.Done;
        default:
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
        // the engine answered but carrying out the answer broke (a refresh, a client action that calls the network): the run ends, with a notice
        notifyError(error);
        return RunEnd.CommandFailed;
      }
    },
    [runLine],
  );

  return { run, feedback, clearFeedback: () => setFeedback(NO_FEEDBACK), confirm };
}
