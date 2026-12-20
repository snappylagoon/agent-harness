import { badgeVariants } from "@/components/ui/badge";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";

import { Link, hashOf, pathFor } from "../../router/Router";
import { withQuery } from "../../lib/Hash";
import { FILE_ROUTE } from "../../screens/attachments/paths";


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

export function SourceLink({ to, children }: { to: string; children: string }) {
  return (
    <Link to={to} className={`${badgeVariants({ variant: "secondary" })} citation`}>
      {children}
    </Link>
  );
}
