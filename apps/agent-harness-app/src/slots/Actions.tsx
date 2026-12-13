import { useQueryClient } from "@tanstack/react-query";
import { Suspense, lazy, useCallback, useEffect, useMemo } from "react";

import { keys } from "../client/Query";
import { performClientAction } from "../features/chat/ClientActions";
import type { ActionEnv } from "../features/chat/ClientActions";
import { settingsAddress } from "../features/settings/SettingsNav";
import { FeedbackKind, useRunCommand } from "../features/chat/useRunCommand";
import { ConfirmKind } from "../features/chat/useRunCommand";
import { notifyInfo } from "../lib/Toast";
import { APP_VERSION } from "../lib/Version";
import { navigate } from "../router/Router";
import { bind, bindArgs, isAppPath } from "./Narrow";
import type { Bindings, UiAction } from "./Narrow";

// What a manifest button or form does. An `app` action is one of the short list of app acts, run through `performClientAction` on a lean
// environment (what is not here, such as the composer's menus, says it is not available). A `navigate` action moves to an app path, never to an address. A `command` action runs the session's command
// through the same hook the composer uses, so its confirmation and its refusals are the ones a person already knows: it is never confirmed
// for them, and its arguments become the text after the name.

const RunConfirm = lazy(() => import("../features/chat/RunDialogs").then((module) => ({ default: module.RunConfirm })));

const unavailable = (): void => notifyInfo("That is not available here.");

const leanEnv = (sessionId: string | null, lastTurnId: string | null): ActionEnv => ({
  sessionId,
  lastTurnId,
  go: navigate,
  focusComposer: () => undefined,
  attachFiles: unavailable,
  openPlus: unavailable,
  // a manifest button has no composer to show a modal over: the same list is the page of the settings
  openModal: (kind) => navigate(settingsAddress(kind)),
  showHelp: unavailable,
  setTheme: unavailable,
  nextTheme: unavailable,
  toggleSidebar: unavailable,
  version: APP_VERSION,
  workspace: async () => null,
  showFolder: async () => false,
  copy: () => undefined,
});

export function useManifestActions(given: Bindings): { readonly run: (action: UiAction, extra?: Readonly<Record<string, string>>) => void; readonly confirm: React.ReactNode } {
  const queries = useQueryClient();
  const sessionId = given.sessionId ?? null;
  const turnId = given.turnId ?? null;
  const env = useMemo(() => leanEnv(sessionId, turnId), [sessionId, turnId]);
  const perform = useCallback((id: string, args: Readonly<Record<string, unknown>>) => performClientAction(id, args, env), [env]);
  // A prompt command started a turn: the chat reads it from the session lists, so they are refreshed.
  const runner = useRunCommand({ sessionId: sessionId ?? "", onStarted: () => void queries.invalidateQueries({ queryKey: keys.sessions.all }), perform });
  const { feedback } = runner;
  useEffect(() => {
    if (feedback.kind === FeedbackKind.Problem) {
      notifyInfo(feedback.title, feedback.message);
    } else if (feedback.kind === FeedbackKind.Usage) {
      notifyInfo(feedback.text);
    }
  }, [feedback]);
  const run = useCallback(
    (action: UiAction, extra: Readonly<Record<string, string>> = {}): void => {
      if (action.type === "navigate") {
        // an app path only: a bound value may not turn it into an address
        const to = bind(action.to, given);
        if (isAppPath(to)) {
          navigate(to);
        }
        return;
      }
      const args = { ...bindArgs(action.args, given), ...extra };
      if (action.type === "app") {
        void perform(action.id, args);
      } else if (sessionId === null) {
        unavailable();
      } else {
        void runner.run({ name: action.name, arguments: [...Object.values(args), ...Object.values(action.params).map((value) => bind(String(value), given))].join(" ") });
      }
    },
    [given, perform, runner, sessionId],
  );
  const confirm =
    runner.confirm.kind === ConfirmKind.Asking ? (
      <Suspense fallback={null}>
        <RunConfirm sessionId={sessionId} line={runner.confirm.line} onAnswer={runner.confirm.answer} />
      </Suspense>
    ) : null;
  return { run, confirm };
}
