import { OPERATIONS } from "@agent-harness/core/OperationContracts";
import { SessionsView } from "./View";


/** The operation a view holds: the whole aspect, or one operation of it, with `also` as a second one folded below it. */
export type ViewScope = { readonly aspect: string; readonly operation?: string; readonly also?: string };

export const VIEW_SCOPE: Readonly<Partial<Record<SessionsView, ViewScope>>> = {
  [SessionsView.Memory]: { aspect: OPERATIONS["memory.extract"].aspect },
  [SessionsView.Compaction]: { aspect: OPERATIONS["compaction.context"].aspect, operation: OPERATIONS["compaction.context"].operation },
  [SessionsView.Summaries]: { aspect: OPERATIONS["summaries.turn"].aspect, operation: OPERATIONS["summaries.turn"].operation, also: OPERATIONS["summaries.commit"].operation },
  [SessionsView.Title]: { aspect: OPERATIONS["title.generate"].aspect },
  [SessionsView.Decisions]: { aspect: OPERATIONS["decisions.decide"].aspect },
  [SessionsView.Catalogue]: { aspect: OPERATIONS["catalogue.select"].aspect },
};

/** The permission check is not a tab of its own: General holds it. */
export const GENERAL_SCOPE: ViewScope = { aspect: OPERATIONS["permission.check"].aspect };

/** The views that edit the settings of one session type: they share the type picker, the search, the YAML and the Save footer. */
export const SETTINGS_VIEWS: readonly SessionsView[] = [
  SessionsView.General,
  SessionsView.Title,
  SessionsView.Decisions,
  SessionsView.Memory,
  SessionsView.Summaries,
  SessionsView.Compaction,
  SessionsView.Catalogue,
];

export const scopesOf = (view: SessionsView): readonly ViewScope[] => (view === SessionsView.General ? [GENERAL_SCOPE] : VIEW_SCOPE[view] === undefined ? [] : [VIEW_SCOPE[view]!]);
