import { PluginCapability, Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IDictationPort, IDictationService, IDictationUtterance } from "@agent-harness/kernel";
import { isStopUtterance } from "./StopWords";

export const DictationPlugin = { Name: "dictation" } as const;

/**
 * Cordis service (`ctx.dictation`) provided by `@agent-harness/plugin-dictation`.
 * Wraps the narrow host `ctx.dictationPort` and adds whole-utterance stop-word detection so downstream plugins
 * (such as `computer-use-dictation`) can `inject: ["dictation"]`.
 */
export class DictationService extends Service implements IDictationService {
  private readonly listeners = new Set<(utterance: IDictationUtterance) => void>();
  private readonly stopListeners = new Set<(utterance: IDictationUtterance) => void>();
  private readonly port: IDictationPort | undefined;

  constructor(ctx: Context, port?: IDictationPort) {
    super(ctx, "dictation");
    this.port = port;
    if (port !== undefined) {
      const unsubscribe = port.subscribe((utterance) => this.dispatch(utterance));
      ctx.effect(() => unsubscribe);
    }
  }

  private dispatch(utterance: IDictationUtterance): void {
    for (const listener of [...this.listeners]) {
      try { listener(utterance); } catch { /* a failing listener never breaks others */ }
    }
    if (utterance.kind !== "partial" && isStopUtterance(utterance.text)) {
      for (const listener of [...this.stopListeners]) {
        try { listener(utterance); } catch { /* a failing listener never breaks others */ }
      }
    }
  }

  subscribe(listener: (utterance: IDictationUtterance) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  onStop(listener: (utterance: IDictationUtterance) => void): () => void {
    this.stopListeners.add(listener);
    return () => { this.stopListeners.delete(listener); };
  }

  isStopUtterance(text: string): boolean {
    return isStopUtterance(text);
  }

  isListening(): boolean {
    return this.port?.isListening() === true;
  }

  async stop(): Promise<void> {
    await this.port?.stop();
  }
}

export default definePlugin({
  name: DictationPlugin.Name,
  capabilities: [PluginCapability.Dictation],
  apply(ctx) {
    const port = ctx.get("dictationPort");
    new DictationService(ctx, port);
  },
});
