import type { MethodParams } from "@agent-harness/client-sdk";
import { browserProfiles } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderTable } from "../Format";
import { confirm } from "./Mcp";

const YES = flag("yes", "boolean", "Do not ask", { short: "y" });
type BrowserProfileMode = MethodParams<"browser_profiles.put">["mode"];
const MODES: readonly BrowserProfileMode[] = browserProfiles["browser_profiles.put"].params.shape.mode.options;

function parseMode(raw: string | undefined): BrowserProfileMode {
  const mode = MODES.find((m) => m === raw);
  if (mode === undefined) {
    throw new UsageError(`--mode is required and is one of: ${MODES.join(", ")}`);
  }
  return mode;
}

const ls: Command = {
  path: ["browser-profiles", "ls"],
  summary: "The browser access profiles (named allow and deny lists of sites), by name",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha browser-profiles ls"],
  async run(ctx) {
    const page = await ctx.client.browserProfiles.list({});
    ctx.print(page, () =>
      orNone(
        renderTable(
          ["id", "name", "mode", "patterns", "revision"],
          page.items.map((p) => [p.id, p.name, p.mode, p.patterns.length, p.revision]),
        ),
        page.items.length,
        "browser profiles",
      ),
    );
  },
};

const get: Command = {
  path: ["browser-profiles", "get"],
  summary: "One browser access profile by id or name: its mode, description, revision and patterns",
  usage: "<profile-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha browser-profiles get allowlist"],
  async run(ctx) {
    const { profile } = await ctx.client.browserProfiles.get({ profileId: ctx.args[0]! });
    ctx.print({ profile }, () =>
      [
        `${profile.name} (${profile.id})`,
        `mode      ${profile.mode}`,
        `revision  ${profile.revision}`,
        ...(profile.description === "" ? [] : [`about     ${profile.description}`]),
        "patterns",
        ...(profile.patterns.length === 0 ? ["  (none)"] : profile.patterns.map((p) => `  ${p}`)),
      ].join("\n"),
    );
  },
};

const put: Command = {
  path: ["browser-profiles", "put"],
  summary: "Admin: create or replace a browser access profile (hosts or *.host patterns; deny wins)",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("mode", "string", `What the patterns mean: ${MODES.join(" or ")}`, { value: "<mode>" }),
    flag("pattern", "list", "A host or *.host (repeat the flag for each)", { value: "<host>" }),
    flag("description", "string", "What the profile is for", { value: "<text>" }),
    flag("id", "string", "The profile to replace (a rename keeps its id); default: the slug of the name", { value: "<profile-id>" }),
  ],
  examples: ['agha browser-profiles put "Allowlist" --mode allow_list --pattern example.com --pattern "*.docs.example.com"'],
  async run(ctx) {
    const mode = parseMode(ctx.flags.string("mode"));
    const profileId = ctx.flags.string("id");
    const description = ctx.flags.string("description");
    const { profile } = await ctx.client.browserProfiles.put({
      ...(profileId === undefined ? {} : { profileId }),
      name: ctx.args[0]!,
      ...(description === undefined ? {} : { description }),
      mode,
      patterns: ctx.flags.list("pattern"),
    });
    ctx.print({ profile }, () => `saved ${profile.id}  ${profile.name} (${profile.mode}, ${profile.patterns.length} pattern(s))`);
  },
};

const del: Command = {
  path: ["browser-profiles", "delete"],
  summary: "Admin: remove a browser access profile",
  usage: "<profile-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [YES],
  examples: ["agha browser-profiles delete allowlist --yes"],
  async run(ctx) {
    await confirm(ctx, `remove browser profile ${ctx.args[0]}?`, "not removed");
    const result = await ctx.client.browserProfiles.delete({ profileId: ctx.args[0]! });
    ctx.print(result, () => (result.removed ? `removed ${ctx.args[0]}` : "nothing removed"));
  },
};

export const BROWSER_PROFILE_COMMANDS: readonly Command[] = [ls, get, put, del];
