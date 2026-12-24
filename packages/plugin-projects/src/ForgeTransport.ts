/** How bytes move to a provider (the gh CLI, an HTTP client, a fake). Providers build requests; a transport sends them. */
export interface TransportRequest {
  readonly host: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly input?: string;
  readonly timeoutMs?: number;
}

export interface TransportResponse {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
  readonly timedOut?: boolean;
}

export interface ForgeTransport {
  /** Rejects with the signal's reason when `signal` aborts. */
  run(request: TransportRequest, signal: AbortSignal): Promise<TransportResponse>;
}
