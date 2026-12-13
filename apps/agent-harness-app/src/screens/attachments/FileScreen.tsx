import { FilePanel } from "../../features/attachments/FilePanel";
import { hashParam, withQuery } from "../../lib/Hash";
import { Link } from "../../router/Router";
import { ATTACHMENTS_ROUTE } from "./paths";

// One file, open at the page, slide or sheet a citation named (`?unit=<index>`): the file panel (shared with the chat's attachments dialog) with a
// link back to the session's list.

export function FileScreen({ fileId }: { fileId: string }) {
  const wanted = Number(hashParam("unit") ?? "0");
  const unit = Number.isInteger(wanted) && wanted >= 0 ? wanted : 0;
  return (
    <FilePanel
      fileId={fileId}
      unit={unit}
      leading={(sessionId) =>
        sessionId === null ? null : (
          <Link to={withQuery(ATTACHMENTS_ROUTE, { session: sessionId })} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
            Attachments
          </Link>
        )
      }
    />
  );
}
