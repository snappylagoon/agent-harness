import { assertNever } from "@agent-harness/client-sdk";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChatMode } from "./ChatMode";

export function ThreadNotice({ mode, message, onRetry }: { mode: ChatMode; message: string; onRetry: () => void }) {
  switch (mode) {
    case ChatMode.Loading:
      return <Skeleton className="h-24 w-full" role="status" aria-label="Loading the conversation" />;
    case ChatMode.Failed:
      return (
        <Alert variant="destructive" role="alert" aria-label="Conversation error">
          <AlertDescription>{message}</AlertDescription>
          <Button type="button" size="sm" variant="outline" className="col-start-2 mt-1 w-fit" onClick={onRetry}>
            Retry
          </Button>
        </Alert>
      );
    case ChatMode.Archived:
    case ChatMode.Mutating:
    case ChatMode.Running:
    case ChatMode.Idle:
      return null;
    default:
      return assertNever(mode, "chat mode");
  }
}
