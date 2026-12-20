
export type AiAuthRequest = {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array | null;
};

export class AiAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiAuthError";
  }
}

export interface IAiAuth {
  headers(request: AiAuthRequest): Promise<Record<string, string>>;
}

export class BearerAuth implements IAiAuth {
  private readonly token: string;

  constructor(token: string) {
    if (!token) {
      throw new AiAuthError("a bearer token is required, and none was given");
    }
    this.token = token;
  }

  async headers(): Promise<Record<string, string>> {
    return { Authorization: `Bearer ${this.token}` };
  }
}

export function authenticatedFetch(auth: IAiAuth, fetchFn: typeof fetch = fetch): typeof fetch {
  const wrapped = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    const body = request.body === null ? null : new Uint8Array(await request.clone().arrayBuffer());
    const added = await auth.headers({
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers.entries()),
      body,
    });
    const headers = new Headers(request.headers);
    for (const [name, value] of Object.entries(added)) {
      headers.set(name, value);
    }
    return fetchFn(new Request(request, { headers }));
  };
  return wrapped as typeof fetch;
}
