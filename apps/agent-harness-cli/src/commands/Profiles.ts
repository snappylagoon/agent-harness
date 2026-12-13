import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { configPath, readConfig, writeConfig } from "../ConfigFile";
import { orNone, renderPairs, renderTable } from "../Format";
import type { ConfigFile, LocalSettings, Profile } from "../Settings";

const file = (ctx: { io: { env: Readonly<Record<string, string | undefined>>; platform: string } }): string => configPath(ctx.io.env, ctx.io.platform);

const ls: Command = {
  path: ["profile", "ls"],
  summary: "The profiles of the config file (a token is never shown, only where it comes from)",
  usage: "",
  min: 0,
  max: 0,
  client: false,
  flags: [],
  examples: ["agha profile ls", "agha profile ls --json"],
  async run(ctx) {
    const config = readConfig(file(ctx));
    const rows = Object.entries(config.profiles ?? {}).map(([name, p]) => ({
      name,
      default: config.defaultProfile === name,
      url: p.url ?? null,
      token: p.tokenEnv !== undefined ? `env ${p.tokenEnv}` : p.token !== undefined ? "stored" : null,
      local: p.local?.plugins ?? null,
    }));
    ctx.print(rows, () => orNone(renderTable(["name", "default", "url", "token", "local plugins"], rows.map((r) => [r.name, r.default ? "*" : "", r.url, r.token, r.local])), rows.length, "profiles"));
  },
};

const show: Command = {
  path: ["profile", "show"],
  summary: "The settings this command line resolves to: profile, server or in-process host, where the token comes from",
  usage: "",
  min: 0,
  max: 0,
  client: false,
  flags: [],
  examples: ["agha profile show", "agha profile show --profile work --json"],
  async run(ctx) {
    const s = ctx.settings;
    const view = { configFile: file(ctx), profile: s.profile, mode: s.mode, url: s.url, token: s.token === null ? "not set" : `set (from ${s.tokenSource})`, local: s.local };
    ctx.print(view, () =>
      renderPairs([
        ["config file", view.configFile],
        ["profile", view.profile],
        ["mode", view.mode],
        ["url", view.url],
        ["token", view.token],
        ["plugins", s.local.plugins],
        ["agent model", s.local.agentModel],
        ["files", s.local.files],
        ["tenant", s.local.tenant],
      ]),
    );
  },
};

const set: Command = {
  path: ["profile", "set"],
  summary: "Create or change a profile from --url, --token (stored; prefer --token-env), --plugins, --agent-model, --files, --tenant; the first profile becomes the default",
  usage: "<name>",
  min: 1,
  max: 1,
  client: false,
  flags: [flag("token-env", "string", "Read the token from this environment variable instead of storing it", { value: "<VAR>" })],
  examples: ["agha profile set work --url https://harness.example.com --token-env AGENT_HARNESS_TOKEN", "agha profile set dev --plugins config/plugins.yaml --agent-model fake:scripted"],
  async run(ctx) {
    const path = file(ctx);
    const config = readConfig(path);
    const name = ctx.args[0]!;
    const old: Profile = config.profiles?.[name] ?? {};
    const local: LocalSettings = {
      ...old.local,
      ...pick("plugins", ctx.flags.string("plugins")),
      ...pick("agentModel", ctx.flags.string("agent-model")),
      ...pick("files", ctx.flags.string("files")),
      ...pick("tenant", ctx.flags.string("tenant")),
    };
    const tokenEnv = ctx.flags.string("token-env");
    const token = ctx.flags.string("token");
    const next: Profile = {
      ...old,
      ...pick("url", ctx.flags.string("url")),
      ...(token === undefined ? {} : { token }),
      ...(tokenEnv === undefined ? {} : { tokenEnv }),
      ...(Object.keys(local).length === 0 ? {} : { local }),
    };
    const updated: ConfigFile = { ...config, defaultProfile: config.defaultProfile ?? name, profiles: { ...config.profiles, [name]: next } };
    writeConfig(path, updated);
    ctx.print({ profile: name, path }, () => `saved profile ${name} in ${path}`);
  },
};

const use: Command = {
  path: ["profile", "use"],
  summary: "Make a profile the default",
  usage: "<name>",
  min: 1,
  max: 1,
  client: false,
  flags: [],
  examples: ["agha profile use work"],
  async run(ctx) {
    const path = file(ctx);
    const config = readConfig(path);
    const name = ctx.args[0]!;
    if (config.profiles?.[name] === undefined) {
      throw new UsageError(`no profile ${name} (see: agha profile ls)`);
    }
    writeConfig(path, { ...config, defaultProfile: name });
    ctx.print({ defaultProfile: name }, () => `${name} is the default profile`);
  },
};

const rm: Command = {
  path: ["profile", "rm"],
  summary: "Remove a profile",
  usage: "<name>",
  min: 1,
  max: 1,
  client: false,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha profile rm old --yes"],
  async run(ctx) {
    const path = file(ctx);
    const config = readConfig(path);
    const name = ctx.args[0]!;
    if (!ctx.flags.bool("yes")) {
      const answer = await ctx.io.readLine(`remove profile ${name}? [y/N] `);
      if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
        throw new UsageError("not removed: pass --yes, or answer y");
      }
    }
    if (config.profiles?.[name] === undefined) {
      throw new UsageError(`no profile ${name} (see: agha profile ls)`);
    }
    const { [name]: _gone, ...rest } = config.profiles;
    const { defaultProfile, ...others } = config;
    writeConfig(path, { ...others, ...(defaultProfile === undefined || defaultProfile === name ? {} : { defaultProfile }), profiles: rest });
    ctx.print({ removed: name }, () => `removed ${name}`);
  },
};

function pick<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
}

export const PROFILE_COMMANDS: readonly Command[] = [ls, show, set, use, rm];
