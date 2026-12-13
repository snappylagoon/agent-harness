/** Where a client talks to and the token it shows there. */
export type Endpoint = { readonly baseUrl: string; readonly token: string };

/** A holder of the current endpoint: a client reads it for every request and every socket connection, so `set` moves it to another server. */
export type EndpointRef = {
  current(): Endpoint;
  /** Point the client at another endpoint; listeners run only when `baseUrl` or `token` changed. */
  set(next: Endpoint): void;
  /** Be told after a change; the returned function stops it. */
  subscribe(listener: (next: Endpoint, previous: Endpoint) => void): () => void;
};

export function createEndpointRef(initial: Endpoint): EndpointRef {
  let value: Endpoint = { baseUrl: initial.baseUrl, token: initial.token };
  const listeners = new Set<(next: Endpoint, previous: Endpoint) => void>();
  return {
    current: () => value,
    set(next) {
      const previous = value;
      if (next.baseUrl === previous.baseUrl && next.token === previous.token) {
        return;
      }
      value = { baseUrl: next.baseUrl, token: next.token };
      for (const listener of [...listeners]) {
        listener(value, previous);
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The options that name a server: a fixed `baseUrl` and `token` (a function for a changing token), or an `endpoint` that can move. */
export type EndpointOptions = {
  readonly baseUrl?: string;
  readonly token?: string | (() => string | Promise<string>);
  /** When given it takes precedence over `baseUrl` and `token`. */
  readonly endpoint?: EndpointRef;
};

export type ResolvedEndpoint = {
  readonly ref: EndpointRef;
  /** The origin without trailing slashes, read now. */
  base(): string;
  /** The bearer token, read now. */
  token(): Promise<string>;
};

/** One code path for both forms: `baseUrl`/`token` are wrapped in a private ref. */
export function resolveEndpoint(options: EndpointOptions): ResolvedEndpoint {
  const { endpoint, baseUrl, token } = options;
  if (endpoint === undefined && baseUrl === undefined) {
    throw new TypeError("createClient needs `baseUrl` and `token`, or an `endpoint`");
  }
  const ref = endpoint ?? createEndpointRef({ baseUrl: baseUrl!, token: typeof token === "string" ? token : "" });
  const tokenFn = endpoint === undefined && typeof token === "function" ? token : undefined;
  return {
    ref,
    base: () => ref.current().baseUrl.replace(/\/+$/, ""),
    token: async () => (tokenFn === undefined ? ref.current().token : await tokenFn()),
  };
}
