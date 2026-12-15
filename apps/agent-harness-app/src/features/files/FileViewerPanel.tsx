import { ArrowLeftIcon } from "lucide-react";
import type { KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";

import { resolveViewer } from "../viewer/Registry";
import { SuspendedCodeViewer } from "../viewer/LazyCodeViewer";
import { ViewerStatus } from "../viewer/ViewerState";
import type { ViewerState } from "../viewer/ViewerState";
import { messageFor } from "./ViewerMessages";

// The viewer of the Files tab: a header row with Back and the file name, then the file read-only (or a quiet area while it loads, or why it could not be read).

type Props = { readonly viewer: Exclude<ViewerState, { status: typeof ViewerStatus.Idle }>; readonly onBack: () => void; readonly onRetry: () => void };

export function FileViewerPanel({ viewer, onBack, onRetry }: Props) {
  const name = viewer.path.split(/[\\/]/).pop() ?? viewer.path;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      onBack();
    }
  };
  return (
    <div data-slot="file-viewer" className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <div className="flex h-(--chrome-height) shrink-0 items-center gap-0.5 px-1">
        <Button type="button" variant="ghost" size="icon-sm" className="size-(--chrome-control-height) shrink-0" aria-label="Back to files" title="Back to files" autoFocus onClick={onBack}>
          <ArrowLeftIcon />
        </Button>
        <span className="min-w-0 flex-1 truncate text-sm font-medium" title={viewer.path}>{name}</span>
      </div>
      <div className="min-h-0 flex-1">
        {viewer.status === ViewerStatus.Loading ? (
          <div role="status" aria-busy="true" aria-label="Loading the file" className="h-full" />
        ) : viewer.status === ViewerStatus.Error ? (
          <div className="flex items-center gap-2 px-3 py-3 text-sm text-muted-foreground">
            <span className="min-w-0 flex-1">{messageFor(viewer.reason)}</span>
            <Button type="button" size="xs" variant="outline" onClick={onRetry}>Retry</Button>
          </div>
        ) : (
          <div className="flex h-full flex-col">
            {viewer.file.truncated ? <p className="shrink-0 px-3 py-1 text-xs text-muted-foreground">Truncated: only the start of the file is shown.</p> : null}
            <div className="min-h-0 flex-1">
              <SuspendedCodeViewer path={viewer.file.path} content={viewer.file.content} language={resolveViewer(viewer.file.path).language} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
