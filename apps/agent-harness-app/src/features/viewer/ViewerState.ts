// The state machine of one open file viewer: one pure reducer, no I/O. The caller supplies the request ids and runs the read the state asks for
// (a state in `Loading` is one read); the answer comes back as an event carrying the id it was asked under, so an answer for an old request is dropped.
//
// | State   | Event             | Next    | Notes                                                    |
// | Idle    | Open(path)        | Loading | the request id is recorded                               |
// | Loading | Loaded(id, file)  | Ready   | a stale id changes nothing                               |
// | Loading | Failed(id, reason)| Error   | a stale id changes nothing; the reason is kept           |
// | Loading | Open(other)       | Loading | the old request is stale                                 |
// | Ready   | Open(other)       | Loading |                                                          |
// | Error   | Open(other)       | Loading |                                                          |
// | Error   | Retry(id)         | Loading | same path, a new request id                              |
// | any     | Close             | Idle    | Idle stays the same object; Retry outside Error changes nothing |

export const ViewerStatus = { Idle: "idle", Loading: "loading", Ready: "ready", Error: "error" } as const;

export type ViewerFile = {
  readonly path: string;
  readonly content: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly truncated: boolean;
  readonly encoding: string;
};

export type ViewerState =
  | { readonly status: typeof ViewerStatus.Idle }
  | { readonly status: typeof ViewerStatus.Loading; readonly path: string; readonly requestId: string }
  | { readonly status: typeof ViewerStatus.Ready; readonly path: string; readonly file: ViewerFile }
  | { readonly status: typeof ViewerStatus.Error; readonly path: string; readonly reason: string };

export const ViewerEventKind = { Open: "open", Loaded: "loaded", Failed: "failed", Retry: "retry", Close: "close" } as const;

export type ViewerEvent =
  | { readonly type: typeof ViewerEventKind.Open; readonly path: string; readonly requestId: string }
  | { readonly type: typeof ViewerEventKind.Loaded; readonly requestId: string; readonly file: ViewerFile }
  | { readonly type: typeof ViewerEventKind.Failed; readonly requestId: string; readonly reason: string }
  | { readonly type: typeof ViewerEventKind.Retry; readonly requestId: string }
  | { readonly type: typeof ViewerEventKind.Close };

export const initialViewer: ViewerState = { status: ViewerStatus.Idle };

export function viewerReducer(state: ViewerState, event: ViewerEvent): ViewerState {
  switch (event.type) {
    case ViewerEventKind.Open:
      return { status: ViewerStatus.Loading, path: event.path, requestId: event.requestId };
    case ViewerEventKind.Loaded:
      return state.status === ViewerStatus.Loading && state.requestId === event.requestId ? { status: ViewerStatus.Ready, path: state.path, file: event.file } : state;
    case ViewerEventKind.Failed:
      return state.status === ViewerStatus.Loading && state.requestId === event.requestId ? { status: ViewerStatus.Error, path: state.path, reason: event.reason } : state;
    case ViewerEventKind.Retry:
      return state.status === ViewerStatus.Error ? { status: ViewerStatus.Loading, path: state.path, requestId: event.requestId } : state;
    case ViewerEventKind.Close:
      return state.status === ViewerStatus.Idle ? state : initialViewer;
    default: {
      const unreachable: never = event;
      return unreachable;
    }
  }
}

export const isLoading = (state: ViewerState): boolean => state.status === ViewerStatus.Loading;
export const canRetry = (state: ViewerState): boolean => state.status === ViewerStatus.Error;
export const viewerPath = (state: ViewerState): string | null => (state.status === ViewerStatus.Idle ? null : state.path);
export const readyFile = (state: ViewerState): ViewerFile | null => (state.status === ViewerStatus.Ready ? state.file : null);
