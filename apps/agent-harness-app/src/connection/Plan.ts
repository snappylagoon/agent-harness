// How the UI finds its backend: three modes, one `AgentClient`.
//   tauri    the app shell is running: it starts the sidecar and gives the URL and the token (connection/Connect.ts)
//   browser  a plain page (dev server, a remote server): `?api=<url>&token=<token>` or VITE_AGENT_HARNESS_URL and _TOKEN
//   demo     no backend at all: the client-sdk's fake over an in-memory world (demo/Backend.ts); `?demo`, VITE_AGENT_HARNESS_MODE=demo,
//            and the fallback of a plain page that was given no server

export type ConnectionPlan =
  | { readonly mode: "tauri" }
  | { readonly mode: "browser"; readonly url: string; readonly token: string }
  | { readonly mode: "demo"; readonly why: "requested" | "no_server" };

export type PlanInput = {
  /** `location.search` */
  readonly search: string;
  /** The Vite env (`import.meta.env`) */
  readonly env: Readonly<Record<string, string | boolean | undefined>>;
  /** Whether the Tauri runtime is present (`"__TAURI_INTERNALS__" in window`) */
  readonly tauri: boolean;
};

const text = (value: string | boolean | undefined): string | null => (typeof value === "string" && value !== "" ? value : null);

export function planConnection({ search, env, tauri }: PlanInput): ConnectionPlan {
  const query = new URLSearchParams(search);
  if (query.has("demo") || text(env["VITE_AGENT_HARNESS_MODE"]) === "demo") {
    return { mode: "demo", why: "requested" };
  }
  if (tauri) {
    return { mode: "tauri" };
  }
  const url = query.get("api") ?? text(env["VITE_AGENT_HARNESS_URL"]);
  const token = query.get("token") ?? text(env["VITE_AGENT_HARNESS_TOKEN"]);
  if (url !== null && token !== null) {
    return { mode: "browser", url, token };
  }
  return { mode: "demo", why: "no_server" };
}

/** The query string without the credentials, so the token does not stay in the address bar or the history. */
export function withoutCredentials(search: string): string {
  const query = new URLSearchParams(search);
  query.delete("token");
  const rest = query.toString();
  return rest === "" ? "" : `?${rest}`;
}
