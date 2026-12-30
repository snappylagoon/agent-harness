import { expect, spyOn, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { S3Requests, s3NotCompleted } from "@agent-harness/sessions/files/S3Requests";

test("Smithy signs the exact encoded path, version query and conditional headers", async () => {
  const fetching = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    expect(url.pathname).toBe("/fixture/prefix/tenant%20%2B%25/hash");
    expect(url.searchParams.get("versionId")).toBe("version/+= %");
    expect(init?.method).toBe("DELETE");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(headers.get("authorization")?.startsWith("AWS4-HMAC-SHA256 ")).toBe(true);
    expect(headers.get("authorization")).toContain("if-match");
    expect(headers.get("x-amz-content-sha256")).toHaveLength(64);
    expect(headers.get("if-match")).toBe('"revision"');
    return new Response(null, { status: 204 });
  });
  try {
    const requests = new S3Requests({ endpoint: "http://s3.invalid:9000", bucket: "fixture", region: "us-east-1", accessKeyId: "fixture-access", secretAccessKey: "fixture-signing-value" });
    await requests.request("DELETE", "prefix/tenant +%/hash", { query: { versionId: "version/+= %" }, headers: { "if-match": '"revision"' } });
    expect(fetching).toHaveBeenCalledTimes(1);
  } finally { fetching.mockRestore(); }
});

for (const phase of ["preparation", "transport"] as const) test(`${phase} failures have explicit noncompletion evidence`, async () => {
  const fetching = spyOn(globalThis, "fetch").mockRejectedValue(new Error("fixture transport interrupted"));
  try {
    const requests = new S3Requests({ endpoint: "http://s3.invalid", bucket: "fixture", region: "us-east-1", accessKeyId: "fixture-access", secretAccessKey: "fixture-signing-value",
      ...(phase === "preparation" ? { credentials: async () => { throw new Error("fixture provider refused"); } } : {}),
    });
    let failure: unknown;
    try { await requests.request("DELETE", "fixture-object"); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error);
    expect(s3NotCompleted(failure)).toBe(phase === "preparation");
    expect(fetching).toHaveBeenCalledTimes(phase === "preparation" ? 0 : 1);
    expect(s3NotCompleted(Object.assign(new Error("untrusted status"), { status: 403 }))).toBe(false);
  } finally { fetching.mockRestore(); }
});

for (const source of ["explicit", "provider"] as const) test(`temporary session ${source} credentials sign the actual request and token`, async () => {
  // Synthetic values only; every fetch is intercepted before any network I/O.
  const credentials = { accessKeyId: "synthetic-access", secretAccessKey: "synthetic-signing-value", sessionToken: "synthetic-session-token-not-a-credential" };
  const payload = new TextEncoder().encode("synthetic temporary session payload");
  const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
  const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  let providerCalls = 0;
  const fetching = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input)), headers = new Headers(init?.headers);
    expect(init?.method).toBe("PUT");
    expect(init?.body).toBe(payload);
    expect(headers.get("x-amz-security-token")).toBe(credentials.sessionToken);
    expect(headers.get("x-amz-content-sha256")).toBe(sha256(payload));
    const auth = /^AWS4-HMAC-SHA256 Credential=([^, ]+), SignedHeaders=([^, ]+), Signature=([a-f0-9]{64})$/.exec(headers.get("authorization") ?? "");
    expect(auth).not.toBeNull();
    const [access, day, region, service, terminal] = auth![1]!.split("/");
    expect([access, region, service, terminal]).toEqual([credentials.accessKeyId, "us-east-1", "s3", "aws4_request"]);
    expect(headers.get("x-amz-date")?.slice(0, 8)).toBe(day);
    const names = auth![2]!.split(";");
    expect(names).toContain("x-amz-security-token");
    const query = [...url.searchParams].map(([key, value]) => [encode(key), encode(value)] as const).sort(([ak, av], [bk, bv]) => ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0).map(([key, value]) => key + "=" + value).join("&");
    // Independently verify the captured SigV4 request with Node crypto, not the signer under test.
    const signature = (received: Headers): string => {
      const canonicalHeaders = names.map(name => name + ":" + (received.get(name) ?? "").trim().replace(/ +/g, " ")).join("\n") + "\n";
      const canonical = ["PUT", url.pathname, query, canonicalHeaders, names.join(";"), sha256(payload)].join("\n");
      const scope = [day, region, service, terminal].join("/");
      const toSign = ["AWS4-HMAC-SHA256", received.get("x-amz-date")!, scope, sha256(canonical)].join("\n");
      let key: Uint8Array = Buffer.from("AWS4" + credentials.secretAccessKey);
      for (const part of [day, region, service, terminal]) key = createHmac("sha256", key).update(part!).digest();
      return createHmac("sha256", key).update(toSign).digest("hex");
    };
    expect(signature(headers)).toBe(auth![3]);
    const changed = new Headers(headers);
    changed.set("x-amz-security-token", "synthetic-different-session-token");
    expect(signature(changed)).not.toBe(auth![3]);
    return new Response(null, { status: 200 });
  });
  try {
    const requests = new S3Requests({ endpoint: "http://s3.invalid:9000", bucket: "fixture", region: "us-east-1",
      ...(source === "explicit" ? credentials : { credentials: async () => { providerCalls++; return credentials; } }),
    });
    await requests.request("PUT", "tenant +%/hash", { body: payload, query: { versionId: "temporary/+= %" }, headers: { "if-none-match": "*" } });
    expect(providerCalls).toBe(source === "provider" ? 1 : 0);
    expect(fetching).toHaveBeenCalledTimes(1);
  } finally { fetching.mockRestore(); }
});
