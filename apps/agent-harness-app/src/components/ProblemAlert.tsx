import { TriangleAlertIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useDismissible } from "../lib/useDismissible";

export function ProblemAlert({ message, title }: { message: string; title?: string }) {
  const { shown, dismiss } = useDismissible(message);
  if (!shown) {
    return null;
  }
  return (
    <Alert variant="destructive" onDismiss={dismiss}>
      {title === undefined ? null : <AlertTitle>{title}</AlertTitle>}
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}
