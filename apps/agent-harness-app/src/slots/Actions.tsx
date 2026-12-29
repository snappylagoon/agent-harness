import { useQueryClient } from "@tanstack/react-query";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef } from "react";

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


const RunConfirm = lazy(() => import("../features/chat/RunDialogs").then((module) => ({ default: module.RunConfirm })));

const unavailable = (): void => notifyInfo("That is not available here.");

const leanEnv = (sessionId: string | null, lastTurnId: string | null): ActionEnv => ({
  sessionId,
  lastTurnId,
  go: navigate,
  focusComposer: () => undefined,
  attachFiles: unavailable,
  openPlus: unavailable,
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
  const runner = useRunCommand({ sessionId: sessionId ?? "", onStarted: () => void queries.invalidateQueries({ queryKey: keys.sessions.all }), perform });
  const { feedback } = runner;
  // Told once: the effect runs again when a hidden chat is shown.
  const told = useRef(feedback);
  useEffect(() => {
    if (told.current === feedback) return;
    told.current = feedback;
    if (feedback.kind === FeedbackKind.Problem) {
      notifyInfo(feedback.title, feedback.message);
    } else if (feedback.kind === FeedbackKind.Usage) {
      notifyInfo(feedback.text);
    }
  }, [feedback]);
  const run = useCallback(
    (action: UiAction, extra: Readonly<Record<string, string>> = {}): void => {
      if (action.type === "navigate") {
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
