import { useQuery } from "@tanstack/react-query";
import { Minimize2Icon } from "lucide-react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { Link, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { compactionLabel, separatorLabel } from "./SeparatorText";
import { CompactionStatus } from "../../feed/Reducer";
import type { Part, TurnSeparator } from "../../feed/Reducer";


function Divider({ kind, children }: { readonly kind: string; readonly children: React.ReactNode }) {
  return (
    <div role="separator" data-separator={kind} className="flex items-center gap-3 py-1 text-xs text-muted-foreground">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <span className="max-w-[80%] text-center">{children}</span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  );
}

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

const addressText = (address: string): string => address;

export function CompactionRow({ part }: { readonly part: Extract<Part, { readonly kind: "compaction" }> }) {
  return (
    <div role="separator" data-separator="compacted" data-compaction={part.status} aria-busy={part.status === CompactionStatus.Running} className="flex items-center gap-3 py-1 text-xs text-muted-foreground">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <span className={part.status === CompactionStatus.Running ? "flex max-w-[80%] animate-pulse items-center gap-1.5 text-center" : "flex max-w-[80%] items-center gap-1.5 text-center"}>
        <Minimize2Icon aria-hidden className="size-3.5 shrink-0" />
        {compactionLabel(part, addressText)}
      </span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  );
}

export function isAfterSeparator(separator: TurnSeparator): boolean {
  return separator.kind === "compacted" && separator.placement === "after";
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
