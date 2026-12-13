import { badgeVariants } from "@/components/ui/badge";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";

import { Link, hashOf, pathFor } from "../../router/Router";
import { withQuery } from "../../lib/Hash";
import { FILE_ROUTE } from "../../screens/attachments/paths";

// A citation of a file: a link that opens the file at the unit (page, slide, sheet) the answer or the hit came from. It is the Inline Citation
// pattern: a badge-styled link, and a hover card that says which file and which part it opens. A source of another kind (a turn, a fact) uses
// `SourceLink`, the same badge without the card.

export const citationPath = (fileId: string, unitIndex: number | null): string => withQuery(pathFor(FILE_ROUTE, { id: fileId }), { unit: unitIndex });

export function CitationLink({ fileId, unitIndex, fileName, unitLabel }: { fileId: string; unitIndex: number | null; fileName: string | null; unitLabel: string | null }) {
  const label = [fileName ?? "file", unitLabel].filter((part) => part !== null).join(", ");
  return (
    <HoverCard>
      <HoverCardTrigger href={hashOf(citationPath(fileId, unitIndex))} className={`${badgeVariants({ variant: "secondary" })} citation`}>
        {label}
      </HoverCardTrigger>
      <HoverCardContent>
        <p className="font-medium">{fileName ?? "file"}</p>
        <p className="text-muted-foreground">{unitLabel === null ? "Opens the file." : `Opens the file at ${unitLabel}.`}</p>
      </HoverCardContent>
    </HoverCard>
  );
}

/** A citation that points inside the app (a turn of a session, the facts of a session), styled as the file citations are. */
export function SourceLink({ to, children }: { to: string; children: string }) {
  return (
    <Link to={to} className={`${badgeVariants({ variant: "secondary" })} citation`}>
      {children}
    </Link>
  );
}
