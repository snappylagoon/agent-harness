import { HttpRequest } from "@smithy/core/transport";
import { Hash } from "@smithy/core/serde";
import { SignatureV4 } from "@smithy/signature-v4";
import { FileStoreError } from "./FileStore";
import type { S3FileStoreOptions } from "./S3";

const escape = (part: string): string => encodeURIComponent(part).replace(/[!'()*]/g, character => "%" + character.charCodeAt(0).toString(16).toUpperCase());

/** Path-style S3 requests; signing and payload checksums belong to Smithy. No redirects/retries. */
export class S3Requests {
  constructor(private readonly options: S3FileStoreOptions) {}

  async request(method: string, name: string | null, input: { body?: string | Uint8Array; headers?: Record<string, string>; query?: Record<string, string> } = {}): Promise<Response> {
    let prepared: { url: string; headers: Record<string, string> };
    try {
      const options = this.options;
      const region = options.region ?? process.env["S3_REGION"] ?? process.env["AWS_REGION"] ?? "us-east-1";
      const endpoint = new URL(options.endpoint ?? process.env["S3_ENDPOINT"] ?? process.env["AWS_ENDPOINT"] ?? `https://s3.${region}.amazonaws.com`);
      if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || (endpoint.pathname !== "/" && endpoint.pathname !== "")) throw new FileStoreError("store_failed", "s3 endpoint must be an HTTP origin");
      const path = "/" + [options.bucket, ...(name === null ? [] : name.split("/"))].map(escape).join("/");
      const late = options.credentials === undefined ? {} : await options.credentials();
      const accessKeyId = options.accessKeyId ?? late.accessKeyId ?? process.env["S3_ACCESS_KEY_ID"] ?? process.env["AWS_ACCESS_KEY_ID"];
      const secretAccessKey = options.secretAccessKey ?? late.secretAccessKey ?? process.env["S3_SECRET_ACCESS_KEY"] ?? process.env["AWS_SECRET_ACCESS_KEY"];
      const sessionToken = options.sessionToken ?? late.sessionToken ?? process.env["S3_SESSION_TOKEN"] ?? process.env["AWS_SESSION_TOKEN"];
      const request = new HttpRequest({ method, protocol: endpoint.protocol, hostname: endpoint.hostname, port: endpoint.port === "" ? undefined : Number(endpoint.port), path, query: input.query, headers: { host: endpoint.host, ...input.headers }, body: input.body });
      if (accessKeyId === undefined || secretAccessKey === undefined) throw new FileStoreError("store_failed", "s3 signing credentials are unavailable");
      const signer = new SignatureV4({ service: "s3", region, credentials: { accessKeyId, secretAccessKey, ...(sessionToken === undefined ? {} : { sessionToken }) }, sha256: Hash.bind(null, "sha256"), uriEscapePath: false });
      const signed = await signer.sign(request);
      const query = Object.entries(input.query ?? {}).map(([key, value]) => `${escape(key)}=${escape(value)}`).join("&");
      prepared = { url: `${endpoint.origin}${path}${query === "" ? "" : "?" + query}`, headers: signed.headers };
    } catch (error) { throw new S3RequestNotSent(error); }
    // Never label a fetch rejection as unsent: the server may finish it later.
    return await fetch(prepared.url, { method, headers: prepared.headers, body: input.body, redirect: "error", signal: AbortSignal.timeout(30_000) });
  }
}

export class S3RequestNotSent extends Error {
  constructor(cause: unknown) { super("s3 request preparation failed", { cause }); }
}
class S3ResponseFailure extends Error {
  constructor(readonly status: number) { super(`s3 request failed (${status})`); }
}
export function s3Failure(response: Response): Error & { status: number } {
  return new S3ResponseFailure(response.status);
}
/** Only trusted local preparation failures and explicit rejection responses.
 * Generic network errors and 5xx responses never prove remote noncompletion. */
export const s3NotCompleted = (error: unknown): boolean => error instanceof S3RequestNotSent || error instanceof S3ResponseFailure && [400, 401, 403, 404, 405, 409, 412, 429].includes(error.status);
