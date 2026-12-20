export type Endpoint = { readonly baseUrl: string; readonly token: string };

export type EndpointRef = {
  current(): Endpoint;
  set(next: Endpoint): void;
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

export type EndpointOptions = {
  readonly baseUrl?: string;
  readonly token?: string | (() => string | Promise<string>);
  readonly endpoint?: EndpointRef;
};

export type ResolvedEndpoint = {
  readonly ref: EndpointRef;
  base(): string;
  token(): Promise<string>;
};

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
