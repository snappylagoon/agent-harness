import { describe, expect, test } from "bun:test";

import { aiPermissionSettingsNarrowed } from "@agent-harness/agent";
import { withLayerPermissions } from "@agent-harness/sessions/Runtime";
import type { SessionConfig } from "@agent-harness/sessions/records/Settings";

// The permissions a session's settings choose (the composer's Full access and Auto decide, or an older client's edit-tool allow rules) are laid over the agent's own, so the choice widens what the
// agent asks; before that the agent's mode was a ceiling and the turn failed with `permissions_not_allowed`.

const layer = (permissions: Record<string, unknown>): SessionConfig => ({ agent: { permissions } }) as SessionConfig;
const permissionsOf = (own: unknown, config: SessionConfig): any => JSON.parse(JSON.stringify(withLayerPermissions(own, config).permissions ?? null));

describe("withLayerPermissions", () => {
  test("a session with no permissions of its own runs with the agent's", () => {
    expect(permissionsOf({ permissions: { mode: "manual", deny: ["rm"] } }, {})).toEqual({ mode: "manual", deny: ["rm"] });
  });

  test.each([
    ["Full access over a manual agent", { mode: "bypass_permissions", allow: [] }, { mode: "bypass_permissions", allow: [] }],
    ["Auto decide over a manual agent", { mode: "auto", allow: [] }, { mode: "auto", allow: [] }],
    ["edit-tool allow rules over a manual agent", { mode: "manual", allow: ["write_file", "edit_file", "move_file"] }, { mode: "manual", allow: ["write_file", "edit_file", "move_file"] }],
  ])("%s", (_name, chosen, expected) => {
    expect(permissionsOf({}, layer(chosen))).toEqual(expected);
  });

  test("the deny and ask rules of the agent and of the layer are both kept, and a layer cannot drop the agent's", () => {
    const own = { permissions: { mode: "manual", deny: ["rm"], ask: ["git_push"], denyCommands: ["git push*"] } };
    expect(permissionsOf(own, layer({ mode: "bypass_permissions", deny: ["curl"], denyCommands: [] }))).toEqual({
      mode: "bypass_permissions",
      deny: ["rm", "curl"],
      ask: ["git_push"],
      denyCommands: ["git push*"],
    });
  });

  test.each([
    ["bypass_permissions", []],
    ["auto", []],
    ["manual", ["write_file", "edit_file", "move_file"]],
  ])("the turn's own check accepts the session's choice (%s, allow %j) as a request against the result", (mode, allow) => {
    const config = layer({ mode, allow });
    const defaults = withLayerPermissions({}, config).permissions!;
    expect(typeof aiPermissionSettingsNarrowed(defaults, config.agent!.permissions!)).toBe("object");
  });

  test("without the layer the same request is refused, which is the failure this fixes", () => {
    const config = layer({ mode: "bypass_permissions", allow: [] });
    const refused = aiPermissionSettingsNarrowed({ mode: "manual" }, config.agent!.permissions!);
    expect(refused).toBe("this session's mode is manual; a request may make it stricter, not bypass_permissions");
  });
});
