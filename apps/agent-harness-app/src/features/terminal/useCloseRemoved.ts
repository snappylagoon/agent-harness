import { useEffect, useRef } from "react";

import { useClient } from "../../client/ClientProvider";
import { PaneKind } from "../layout/Constants";
import type { LayoutDoc, LayoutScope } from "../layout/Layout";

const terminalIdsOf = (doc: LayoutDoc): Set<string> => new Set(Object.values(doc.panes).flatMap((ref) => (ref.kind === PaneKind.Terminal && ref.terminalId !== undefined ? [ref.terminalId] : [])));

/**
 * A terminal whose pane left the layout is closed on the host (`terminals.close`: the shell and its children are killed). Only a change inside one scope counts:
 * opening another scope's layout, or the window closing, leaves the terminals running (a pane unmounting is not a close).
 */
export function useCloseRemovedTerminals(doc: LayoutDoc, scope: LayoutScope): void {
  const client = useClient();
  const known = useRef<{ readonly key: string; readonly ids: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    const key = `${scope.kind}:${scope.id}`;
    const ids = terminalIdsOf(doc);
    if (known.current?.key === key) {
      for (const id of known.current.ids) {
        if (!ids.has(id)) {
          client.terminals.close({ id }).catch(() => undefined);
        }
      }
    }
    known.current = { key, ids };
  }, [doc, scope, client]);
}
