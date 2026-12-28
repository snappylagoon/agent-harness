import { ForgeId } from "@agent-harness/core/Projects";

import { runGitAsync } from "./GitAsync";
import type { GitRunnerLike } from "./GitAsync";

export interface IParsedRemote {
  readonly protocol: "ssh" | "https" | "http" | "git";
  readonly host: string;
  readonly port: number | null;
  readonly user: string | null;
  readonly owner: string;
  readonly repo: string;
  readonly forge: ForgeId | null;
}

export interface IRemote {
  readonly name: string;
  readonly url: string;
  readonly parsed: IParsedRemote | null;
}

export function forgeOf(host: string): ForgeId | null {
  const name = host.toLowerCase();
  if (name === "github.com" || name.endsWith(".ghe.com")) return ForgeId.Github;
  if (name === "gitlab.com" || name.startsWith("gitlab.")) return ForgeId.Gitlab;
  if (name === "bitbucket.org") return ForgeId.Bitbucket;
  return null;
}

function split(path: string): { owner: string; repo: string } | null {
  const parts = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "").split("/").filter((part) => part !== "");
  if (parts.length < 2) return null;
  return { owner: parts.slice(0, -1).join("/"), repo: parts[parts.length - 1] ?? "" };
}

const SCP = /^(?:([^@/\s]+)@)?([^:/\\\s]{2,}):(?!\/\/)(.+)$/;

export function parseRemoteUrl(url: string): IParsedRemote | null {
  const text = url.trim();
  if (!text.includes("://")) {
    const scp = SCP.exec(text);
    const parts = scp ? split(scp[3] ?? "") : null;
    if (!scp || !parts) return null;
    const host = (scp[2] ?? "").toLowerCase();
    return { protocol: "ssh", host, port: null, user: scp[1] ?? null, ...parts, forge: forgeOf(host) };
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  const protocol = parsed.protocol.replace(/:$/, "");
  if (protocol !== "ssh" && protocol !== "https" && protocol !== "http" && protocol !== "git") return null;
  const parts = split(decodeURIComponent(parsed.pathname));
  const host = parsed.hostname.toLowerCase();
  if (!parts || host === "") return null;
  return { protocol, host, port: parsed.port === "" ? null : Number(parsed.port), user: protocol === "ssh" && parsed.username !== "" ? parsed.username : null, ...parts, forge: forgeOf(host) };
}

export function remoteOf(name: string, url: string): IRemote {
  return { name, url: withoutCredential(url), parsed: parseRemoteUrl(url) };
}

const withoutCredential = (url: string): string => url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, "$1");

export async function readRemotes(root: string, run: GitRunnerLike = runGitAsync): Promise<IRemote[]> {
  let text: string;
  try {
    text = await run(["config", "--get-regexp", "^remote\\..*\\.url$"], root);
  } catch {
    return [];
  }
  const remotes: IRemote[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^remote\.(.+)\.url (.+)$/.exec(line.trim());
    if (match) remotes.push(remoteOf(match[1] ?? "", match[2] ?? ""));
  }
  return remotes.sort((a, b) => Number(b.name === "origin") - Number(a.name === "origin"));
}
