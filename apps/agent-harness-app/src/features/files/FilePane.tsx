import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useReducer, useRef } from "react";

import { Button } from "@/components/ui/button";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { resolveViewer } from "../viewer/Registry";
import { SuspendedCodeViewer } from "../viewer/LazyCodeViewer";
import { ViewerEventKind, ViewerStatus, initialViewer, viewerReducer } from "../viewer/ViewerState";
import { messageFor, reasonOf } from "./ViewerMessages";

// The body of a file tab (`PaneKind.File`): one viewer state machine per tab. It reads the file when it mounts (a restored layout reads it again) and on Retry,
// each read under a fresh request id so an old answer is dropped by the reducer. A missing or no longer granted file ends in the Error state.

const CACHE_MS = 30_000;

export function FilePane({ projectId, path, sessionId }: { readonly projectId: string; readonly path: string; readonly sessionId?: string }) {
  const client = useClient();
  const queries = useQueryClient();
  const [viewer, dispatch] = useReducer(viewerReducer, initialViewer);
  const requests = useRef(0);

  const read = (start: (requestId: string) => void): void => {
    const requestId = `view-${++requests.current}`;
    start(requestId);
    queries
      .fetchQuery({ queryKey: keys.files.view(projectId, path, sessionId ?? null), staleTime: CACHE_MS, retry: false, queryFn: () => client.files.view({ projectId, path, ...(sessionId === undefined ? {} : { sessionId }) }) })
      .then(
        (file) => dispatch({ type: ViewerEventKind.Loaded, requestId, file: { path: file.path, content: file.content, size: file.size, mtimeMs: file.mtimeMs, truncated: file.truncated, encoding: file.encoding } }),
        (error: unknown) => dispatch({ type: ViewerEventKind.Failed, requestId, reason: reasonOf(error) }),
      );
  };
  useEffect(() => {
    read((requestId) => dispatch({ type: ViewerEventKind.Open, path, requestId }));
    // the read is a function of the tab's file only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, path, sessionId]);

  return (
    <div data-slot="file-viewer" data-path={path} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {viewer.status === ViewerStatus.Ready ? (
        <>
          {viewer.file.truncated ? <p className="shrink-0 px-3 py-1 text-xs text-muted-foreground">Truncated: only the start of the file is shown.</p> : null}
          <div className="min-h-0 flex-1">
            <SuspendedCodeViewer path={viewer.file.path} content={viewer.file.content} language={resolveViewer(viewer.file.path).language} />
          </div>
        </>
      ) : viewer.status === ViewerStatus.Error ? (
        <div className="flex items-center gap-2 px-3 py-3 text-sm text-muted-foreground">
          <span className="min-w-0 flex-1">{messageFor(viewer.reason)}</span>
          <Button type="button" size="xs" variant="outline" onClick={() => read((requestId) => dispatch({ type: ViewerEventKind.Retry, requestId }))}>
            Retry
          </Button>
        </div>
      ) : (
        <div role="status" aria-busy="true" aria-label="Loading the file" className="h-full" />
      )}
    </div>
  );
}
