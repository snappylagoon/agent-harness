import { PluginCapability, definePlugin } from "@agent-harness/kernel";
import type { IDictationUtterance } from "@agent-harness/kernel";

export const ComputerUseDictationPlugin = {
  Name: "computer-use-dictation",
  EventStopped: "plugin.computer-use-dictation.stopped",
  EventUtterance: "plugin.computer-use-dictation.utterance",
} as const;

export interface ComputerUseDictationOptions {
  /** Optional callback invoked when a non-stop finalized utterance arrives while computer-use is active. */
  readonly onUtterance?: (utterance: IDictationUtterance, sessions: readonly string[]) => void | Promise<void>;
  /** Optional callback invoked after a spoken stop word cancels active computer-use actions. */
  readonly onStopped?: (utterance: IDictationUtterance, sessions: readonly string[]) => void | Promise<void>;
}

/**
 * Bridge plugin that depends on BOTH `ctx.dictation` (`@agent-harness/plugin-dictation`) and
 * `ctx.computerUse` (`@agent-harness/plugin-computer-tools`) via Cordis `inject`.
 *
 * - Waits in `pending` until both upstream plugins are active.
 * - Spoken stop words (from `dictation.onStop`) immediately cancel all active computer-use actions.
 * - Non-stop finalized phrases while computer-use is active emit `plugin.computer-use-dictation.utterance`.
 * - Automatically disposes its subscriptions if either upstream plugin unmounts or reloads.
 */
export default definePlugin<ComputerUseDictationOptions>({
  name: ComputerUseDictationPlugin.Name,
  inject: ["dictation", "computerUse"],
  capabilities: [PluginCapability.EventsPublish],
  apply(ctx, options = {}) {
    const events = ctx.get("pluginEvents") as { publish(type: string, data: Record<string, unknown>): Promise<void> } | undefined;
    const emit = (type: string, data: Record<string, unknown>): void => {
      if (events === undefined) return;
      void Promise.resolve(events.publish(type, data)).catch(() => undefined);
    };

    const offStop = ctx.dictation.onStop((utterance) => {
      if (!ctx.computerUse.isActive()) return;
      const sessions = ctx.computerUse.activeSessions();
      void ctx.computerUse.cancelAll().finally(() => {
        emit(ComputerUseDictationPlugin.EventStopped, { text: utterance.text, sessions: [...sessions] });
        void Promise.resolve(options.onStopped?.(utterance, sessions)).catch(() => undefined);
      });
    });

    const offUtterance = ctx.dictation.subscribe((utterance) => {
      if (utterance.kind === "partial" || ctx.dictation.isStopUtterance(utterance.text)) return;
      if (!ctx.computerUse.isActive()) return;
      const sessions = ctx.computerUse.activeSessions();
      emit(ComputerUseDictationPlugin.EventUtterance, { kind: utterance.kind, text: utterance.text, sessions: [...sessions] });
      void Promise.resolve(options.onUtterance?.(utterance, sessions)).catch(() => undefined);
    });

    ctx.effect(() => () => {
      offStop();
      offUtterance();
    });
  },
});
