
export type ConnectionPlan =
  | { readonly mode: "tauri" }
  | { readonly mode: "browser"; readonly url: string; readonly token: string }
  | { readonly mode: "demo"; readonly why: "requested" | "no_server" };

export type PlanInput = {
  readonly search: string;
  readonly env: Readonly<Record<string, string | boolean | undefined>>;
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

export function withoutCredentials(search: string): string {
  const query = new URLSearchParams(search);
  query.delete("token");
  const rest = query.toString();
  return rest === "" ? "" : `?${rest}`;
}
