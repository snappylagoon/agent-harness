
export const LOCAL_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);

export const LocalUrlReason = {
  NotAUrl: "not_a_url",
  SchemeNotHttp: "scheme_not_http",
  HostNotLocal: "host_not_local",
  HasCredentials: "has_credentials",
} as const;
export type LocalUrlReason = (typeof LocalUrlReason)[keyof typeof LocalUrlReason];

export type LocalUrlResult = { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly reason: LocalUrlReason };

export function localUrl(input: string, extraHosts: readonly string[] = []): LocalUrlResult {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: LocalUrlReason.NotAUrl };
  }
  if (url.protocol !== "http:") {
    return { ok: false, reason: LocalUrlReason.SchemeNotHttp };
  }
  if (!LOCAL_HOSTS.has(url.hostname) && !extraHosts.some((host) => host.toLowerCase() === url.hostname)) {
    return { ok: false, reason: LocalUrlReason.HostNotLocal };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, reason: LocalUrlReason.HasCredentials };
  }
  return { ok: true, url };
}
