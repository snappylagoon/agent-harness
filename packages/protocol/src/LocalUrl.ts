/**
 * The one rule for "a url on this machine": `http:` only, a loopback host (`127.0.0.1`, `localhost`) or a host the person added by hand,
 * no username or password, any port. `candidate_view` (the agent's browser) and the dock's Browser pane (the app) both use it, so the two
 * cannot drift. No imports: the app loads it in the browser without the core barrel.
 *
 * Protected-path material (docs/SELF_EDIT.md): the CSP `frame-src` of `tauri.conf.json` says the same thing and is pinned by `tests/app/Csp.test.ts`.
 */

export const LOCAL_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);

export const LocalUrlReason = {
  NotAUrl: "not_a_url",
  SchemeNotHttp: "scheme_not_http",
  HostNotLocal: "host_not_local",
  HasCredentials: "has_credentials",
} as const;
export type LocalUrlReason = (typeof LocalUrlReason)[keyof typeof LocalUrlReason];

export type LocalUrlResult = { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly reason: LocalUrlReason };

/** Parses `input` and checks the rule; `extraHosts` are the hosts the person added (compared in lower case, as `URL.hostname` is). */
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
