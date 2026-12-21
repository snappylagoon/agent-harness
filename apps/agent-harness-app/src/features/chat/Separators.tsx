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

function CompactionRule({ kind, label, running = false, status }: { readonly kind: "compacting" | "compacted"; readonly label: string; readonly running?: boolean; readonly status?: CompactionStatus }) {
  return (
    <div role="separator" data-separator={kind} data-compaction={status} aria-busy={running || undefined} className="flex items-center justify-center gap-2.5 py-2 text-xs text-muted-foreground">
      <span aria-hidden className="h-px w-10 bg-gradient-to-r from-transparent to-border" />
      <span className="inline-flex max-w-[80%] items-center gap-1.5 text-center">
        <Minimize2Icon aria-hidden className="size-3.5 shrink-0" />
        <span className={running ? "shimmer-text" : undefined}>{label}</span>
      </span>
      <span aria-hidden className="h-px w-10 bg-gradient-to-l from-transparent to-border" />
    </div>
  );
}

export function CompactingDivider() {
  return <CompactionRule kind="compacting" label="Compacting context…" running />;
}

export function CompactedDivider({ separator, modelName }: { readonly separator: Extract<TurnSeparator, { readonly kind: "compacted" }>; readonly modelName: (address: string) => string }) {
  return <CompactionRule kind="compacted" label={separatorLabel(separator, modelName)} />;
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
  const running = part.status === CompactionStatus.Running;
  return <CompactionRule kind={running ? "compacting" : "compacted"} label={compactionLabel(part, addressText)} running={running} status={part.status} />;
}

export function isAfterSeparator(separator: TurnSeparator): boolean {
  return separator.kind === "compacted" && separator.placement === "after";
}

export function isDuringSeparator(separator: TurnSeparator): boolean {
  return separator.kind === "compacted" && separator.placement === "during";
}

export function TurnSeparators({ separators, modelName }: { readonly separators: readonly TurnSeparator[]; readonly modelName: (address: string) => string }) {
  return (
    <>
      {separators.map((separator, index) =>
        separator.kind === "branched" ? (
          <BranchedDivider key={`branched${index}`} sessionId={separator.sessionId} timelineId={separator.timelineId} />
        ) : separator.kind === "compacted" ? (
          <CompactedDivider key={`compacted${index}`} separator={separator} modelName={modelName} />
        ) : (
          <Divider key={`${separator.kind}${index}`} kind={separator.kind}>
            {separatorLabel(separator, modelName)}
          </Divider>
        ),
      )}
    </>
  );
}
