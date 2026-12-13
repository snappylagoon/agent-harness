import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Pagination, PaginationContent, PaginationItem, PaginationNext, PaginationPrevious } from "@/components/ui/pagination";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { Markdown } from "../markdown/Markdown";
import { formatBytes } from "../../lib/Format";
import { withQuery } from "../../lib/Hash";
import { messageOf } from "../../lib/Errors";
import { Link, hashOf, navigate } from "../../router/Router";
import { citationPath } from "../files/Citation";
import { ingestOf, ingestSentence } from "../files/Ingest";
import { usePollWhile } from "../files/Uploads";

// One file, open at the page, slide or sheet `unit`: its extracted text is read through `files.units.read`. The text of a document is untrusted, so
// it goes through Markdown, which shows markup as text and never loads an image or a script. The file screen shows it with the part in the address
// (`?unit=<index>`, links); the chat's attachments dialog shows it `embedded`: the part is state (`onUnit`), the controls are buttons, nothing navigates.

export type FilePanelProps = {
  readonly fileId: string;
  readonly unit: number;
  /** What comes first in the header: the screen's link back to the list, or the dialog's Back button. */
  readonly leading: (sessionId: string | null) => ReactNode;
  /** Embedded only: show another part. */
  readonly onUnit?: (unit: number) => void;
};

export function FilePanel({ fileId, unit, leading, onUnit }: FilePanelProps) {
  const client = useClient();
  const embedded = onUnit !== undefined;

  const file = useQuery({ queryKey: keys.files.get(fileId), queryFn: () => client.files.get({ fileId }) });
  usePollWhile(file.data !== undefined && !ingestOf(file.data.ingestState).settled, () => void file.refetch());
  const units = useQuery({
    queryKey: keys.files.units(fileId, 0),
    queryFn: () => client.files.units.read({ fileId, limit: 100 }),
    enabled: file.data?.ingestState === "ready",
  });

  if (file.isError) {
    return (
      <div className="flex flex-col gap-4">
        {leading(null)}
        <Alert variant="destructive">
          <AlertDescription>{messageOf(file.error)}</AlertDescription>
        </Alert>
      </div>
    );
  }
  if (file.data === undefined) {
    return <Skeleton className="h-24 w-full" aria-label="Loading the file" />;
  }
  const all = units.data?.units ?? [];
  const shown = all.find((candidate) => candidate.unitIndex === unit) ?? all[0];
  const at = shown === undefined ? -1 : all.indexOf(shown);
  const move = (to: number | undefined) => ({
    href: to === undefined || embedded ? undefined : hashOf(citationPath(fileId, to)),
    // Embedded, a part is state and there is no address: the control is a button (focusable, Enter and Space press it).
    ...(embedded && to !== undefined ? { role: "button", tabIndex: 0, onKeyDown: (event: { key: string; preventDefault: () => void }) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onUnit(to); } } } : {}),
    "aria-disabled": to === undefined ? true : undefined,
    className: to === undefined ? "pointer-events-none opacity-50" : "cursor-pointer",
    onClick: (event: { preventDefault: () => void }) => {
      event.preventDefault();
      if (to === undefined) {
        return;
      }
      if (embedded) {
        onUnit(to);
      } else {
        navigate(withQuery(`/files/${encodeURIComponent(fileId)}`, { unit: to }));
      }
    },
  });

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        {leading(file.data.sessionId)}
        <h2 className="text-lg font-semibold">{file.data.name}</h2>
        <span className="text-sm text-muted-foreground">{formatBytes(file.data.bytes)}</span>
        <Badge variant={ingestOf(file.data.ingestState).tone}>{ingestOf(file.data.ingestState).label}</Badge>
      </header>
      {file.data.ingestState !== "ready" ? <p className="text-sm text-muted-foreground">{ingestSentence(file.data.ingestState, file.data.ingestError)}</p> : null}
      {units.isError ? <ProblemAlert message={messageOf(units.error)} /> : null}
      {shown === undefined ? null : (
        <div className="grid gap-4 md:grid-cols-[12rem_1fr]">
          <ScrollArea className="max-h-96">
            <nav aria-label="Parts" className="flex flex-col gap-1">
              {all.map((candidate) => {
                const current = candidate === shown;
                const className = `${buttonVariants({ variant: current ? "secondary" : "ghost", size: "sm" })} justify-start`;
                return embedded ? (
                  <button key={candidate.unitIndex} type="button" aria-current={current ? "true" : undefined} className={className} onClick={() => onUnit(candidate.unitIndex)}>
                    {candidate.label}
                  </button>
                ) : (
                  <Link key={candidate.unitIndex} to={citationPath(fileId, candidate.unitIndex)} aria-current={current ? "true" : undefined} className={className}>
                    {candidate.label}
                  </Link>
                );
              })}
            </nav>
          </ScrollArea>
          <Card role="article" aria-label={shown.label}>
            <CardHeader>
              <CardTitle>{shown.label}</CardTitle>
              <CardDescription>
                Part {at + 1} of {all.length}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <Markdown>{shown.text}</Markdown>
              {shown.truncated ? <p className="text-sm text-muted-foreground">This part was cut short.</p> : null}
              <Pagination>
                <PaginationContent>
                  <PaginationItem>
                    <PaginationPrevious {...move(at <= 0 ? undefined : all[at - 1]!.unitIndex)} />
                  </PaginationItem>
                  <PaginationItem>
                    <PaginationNext {...move(at === -1 || at >= all.length - 1 ? undefined : all[at + 1]!.unitIndex)} />
                  </PaginationItem>
                </PaginationContent>
              </Pagination>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
