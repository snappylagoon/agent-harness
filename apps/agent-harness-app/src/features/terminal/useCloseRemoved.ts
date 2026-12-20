import { useEffect, useRef } from "react";

import { useClient } from "../../client/ClientProvider";
import { layoutKey, PaneKind } from "../layout/Constants";
import type { LayoutDoc, LayoutScope } from "../layout/Layout";

const terminalIdsOf = (doc: LayoutDoc): Set<string> => new Set(Object.values(doc.panes).flatMap((ref) => (ref.kind === PaneKind.Terminal && ref.terminalId !== undefined ? [ref.terminalId] : [])));

export function useCloseRemovedTerminals(doc: LayoutDoc, scope: LayoutScope): void {
  const client = useClient();
  const known = useRef<{ readonly key: string; readonly ids: ReadonlySet<string> } | null>(null);
  useEffect(() => {
    const key = layoutKey(scope.kind, scope.id, scope.sessionId);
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
