import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { Link, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { separatorLabel } from "./SeparatorText";
import type { TurnSeparator } from "../../feed/Reducer";

// The dividers above a turn: a centred muted label with a rule on both sides, one per separator the engine stored for the turn. They are
// drawn from stored data (the transcript's `separators`) and from the feed alike, and are not messages: nothing here is sent to a model.

function Divider({ kind, children }: { readonly kind: string; readonly children: React.ReactNode }) {
  return (
    <div role="separator" data-separator={kind} className="flex items-center gap-3 py-1 text-xs text-muted-foreground">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <span className="max-w-[80%] text-center">{children}</span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  );
}

/** The branch: the title of the source session as a link while it exists, else a plain line. */
function BranchedDivider({ sessionId, timelineId }: { readonly sessionId: string; readonly timelineId: string }) {
  const client = useClient();
  const source = useQuery({ queryKey: keys.sessions.get(sessionId), queryFn: () => client.sessions.get({ sessionId }), retry: false });
  const title = source.data?.session.title ?? null;
  return (
    <Divider kind="branched">
      Branched from{" "}
      {source.isSuccess ? (
        <Link to={pathFor(SESSION_ROUTE, { id: sessionId })} className="font-medium text-foreground underline underline-offset-2">
          {title ?? "Untitled session"}
        </Link>
      ) : (
        <span>{source.isError ? "a session that is gone" : "another session"}</span>
      )}{" "}
      (timeline {timelineId.length > 12 ? timelineId.slice(0, 8) : timelineId})
    </Divider>
  );
}

export function TurnSeparators({ separators, modelName }: { readonly separators: readonly TurnSeparator[]; readonly modelName: (address: string) => string }) {
  return (
    <>
      {separators.map((separator, index) =>
        separator.kind === "branched" ? (
          <BranchedDivider key={`branched${index}`} sessionId={separator.sessionId} timelineId={separator.timelineId} />
        ) : (
          <Divider key={`${separator.kind}${index}`} kind={separator.kind}>
            {separatorLabel(separator, modelName)}
          </Divider>
        ),
      )}
    </>
  );
}
