import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { ErrorBoundary } from "../../lib/ErrorBoundary";
import { EntryPlaceholder } from "../../slots/Placeholder";
import { useComposerReplacement } from "../../slots/Entries";
import type { UiSlot } from "../../slots/Slots";
import type { ComposerSlotContext, Contribution } from "../../slots/Slots";
import { ComposerHostProvider } from "../../modules/ComposerApi";
import type { ComposerHost } from "../../modules/ComposerApi";
import { Composer } from "../chat/Composer";
import type { ComposerProps } from "../chat/Composer";
import { choiceOf } from "../chat/Settings";

// The replaceable composer (slot `chat.composer`, a `one` slot). The built-in is registered as `app/composer` with `replaceable: true`; when a plugin
// entry wins the registry's rules (lowest priority), it is drawn in place of the built-in, with what the built-in has through the slot context (the
// session, whether a turn runs, send and stop). The built-in comes back when the replacement throws, renders nothing, or the plugin goes away.
// Send and Stop stay protected: the replacement calls `send` and `stop`, the host's own functions, so a turn is only ever started by them.

function Replacement({ entry, ctx, onEmpty }: { entry: Contribution<typeof UiSlot.ChatComposer>; ctx: ComposerSlotContext; onEmpty: (id: string) => void }) {
  const node = entry.render(ctx, { index: 0, count: 1 });
  const empty = node === null || node === undefined || node === false;
  useEffect(() => {
    if (empty) {
      onEmpty(entry.id);
    }
  }, [empty, entry.id, onEmpty]);
  return empty ? null : <>{node}</>;
}

const NO_MODEL: ComposerHost["model"] = { id: null, label: null };

/** The winning plugin entry of the slot, or `builtin` when there is none or the entry fails. */
export function ReplaceableComposer({ ctx, builtin, projectId = null, model = NO_MODEL }: { ctx: ComposerSlotContext; builtin: ReactNode; projectId?: string | null; model?: ComposerHost["model"] }) {
  const winner = useComposerReplacement(ctx);
  const [empty, setEmpty] = useState<string | null>(null);
  const host = useMemo<ComposerHost>(() => ({ ctx, projectId, model }), [ctx, projectId, model]);
  if (winner === null || empty === winner.id) {
    return <>{builtin}</>;
  }
  return (
    <ErrorBoundary
      key={winner.id}
      label={`UI slot entry "${winner.id}" failed while rendering`}
      fallback={(error) => (
        <>
          <EntryPlaceholder id={winner.id} reason={error.message} crashed />
          {builtin}
        </>
      )}
    >
      <ComposerHostProvider value={host}>
        <Replacement entry={winner} ctx={ctx} onEmpty={setEmpty} />
      </ComposerHostProvider>
    </ErrorBoundary>
  );
}

/** The call sites' composer: the built-in with the props they give, replaceable by a plugin. */
export function ComposerSlot(props: ComposerProps) {
  const { sessionId, running, onSend, onStop } = props;
  const ctx = useMemo<ComposerSlotContext>(() => ({ ...(sessionId === null ? {} : { sessionId }), running, send: onSend, ...(onStop === undefined ? {} : { stop: onStop }) }), [sessionId, running, onSend, onStop]);
  const chosen = (props.draftModel?.value ?? choiceOf(props.labels)).model;
  const model = useMemo(() => ({ id: chosen === "" ? null : chosen, label: chosen === "" ? null : chosen }), [chosen]);
  return <ReplaceableComposer ctx={ctx} builtin={<Composer {...props} />} model={model} />;
}
