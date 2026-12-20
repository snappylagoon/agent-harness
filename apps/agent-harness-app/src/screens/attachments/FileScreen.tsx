import { FilePanel } from "../../features/attachments/FilePanel";
import { hashParam, withQuery } from "../../lib/Hash";
import { Link } from "../../router/Router";
import { ATTACHMENTS_ROUTE } from "./paths";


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
