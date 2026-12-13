import { TriangleAlertIcon } from "lucide-react";
import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

// The last net under the whole app: an error thrown while rendering unmounts the tree, and React would leave the window blank. This shows
// what happened (the message and the component stack) and a way to try again, instead.

// With a `fallback` it is a small net instead: it shows what the fallback returns for the error and logs under `label` (a slot entry that
// throws leaves a gap, never a blank window; slots/Slot.tsx).
type Props = { readonly children: ReactNode; readonly fallback?: (error: Error) => ReactNode; readonly label?: string };
type State = { readonly error: Error | null; readonly componentStack: string };

/** Reopen the app in safe mode (`?safe=1`: the host serves no user-installed plugin UI), the way out of a plugin that breaks the app. */
function startWithoutPlugins(): void {
  const url = new URL(window.location.href);
  url.searchParams.set("safe", "1");
  window.location.href = url.toString();
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, componentStack: "" };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? "" });
    console.error(this.props.label ?? "The app crashed while rendering", error, info.componentStack);
  }

  override render(): ReactNode {
    const { error, componentStack } = this.state;
    if (error === null) {
      return this.props.children;
    }
    if (this.props.fallback !== undefined) {
      return this.props.fallback(error);
    }
    return (
      <div className="mx-auto flex min-h-screen w-full max-w-xl flex-col justify-center gap-4 p-6">
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>The app stopped working</AlertTitle>
          <AlertDescription>{error.message}</AlertDescription>
        </Alert>
        <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">{`${error.stack ?? ""}${componentStack}`}</pre>
        <div className="flex gap-2 self-start">
          <Button type="button" onClick={() => window.location.reload()}>
            Reload
          </Button>
          <Button type="button" variant="outline" onClick={startWithoutPlugins}>
            Start without plugins
          </Button>
        </div>
      </div>
    );
  }
}
