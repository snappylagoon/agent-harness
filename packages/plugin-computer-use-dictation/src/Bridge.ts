import { PluginCapability, definePlugin } from "@agent-harness/plugin-sdk";
import type { IDictationUtterance } from "@agent-harness/plugin-sdk";

export const ComputerUseDictationPlugin = {
  Name: "computer-use-dictation",
  EventStopped: "plugin.computer-use-dictation.stopped",
  EventUtterance: "plugin.computer-use-dictation.utterance",
} as const;

export interface ComputerUseDictationOptions {
  readonly onUtterance?: (utterance: IDictationUtterance, sessions: readonly string[]) => void | Promise<void>;
  readonly onStopped?: (utterance: IDictationUtterance, sessions: readonly string[]) => void | Promise<void>;
}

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
