import { expect, test } from "bun:test";
import { type BrowserAccessProfileMode, browserRestrictionVerdict, type BrowserRestrictionRule } from "@agent-harness/core";
import { browserProfileNames, resolveBrowserRestriction } from "@agent-harness/sessions/BrowserProfileResolution";
import { newBrowserProfile } from "@agent-harness/sessions/records/index";

const rec = (name: string, mode: BrowserAccessProfileMode, patterns: string[]) => newBrowserProfile({ id: name.toLowerCase(), name, mode, patterns });
const PROFILES = [rec("Deny-A", "deny_list", ["a.example"]), rec("Deny-B", "deny_list", ["b.example"]), rec("Only-A", "allow_list", ["a.example", "c.example"]), rec("Only-B", "allow_list", ["b.example", "c.example"]), rec("Nothing", "allow_list", [])];
const lookup = (name: string) => PROFILES.find((profile) => profile.name === name) ?? null;
const layer = (name?: string) => (name === undefined ? undefined : { agent: { browser: { profile: name } } });
const resolve = (type?: string, agent?: string, session?: string) => resolveBrowserRestriction(browserProfileNames(layer(type) ?? null, layer(agent), layer(session)), lookup);
const refuses = (origin: string, ...names: [string?, string?, string?]) => browserRestrictionVerdict(resolve(...names).restriction, origin)?.rule;

test("the names come in ladder order and a layer with none is left out", () => {
  expect(browserProfileNames(layer("T") ?? null, undefined, layer("S"))).toEqual([{ layer: "type", name: "T" }, { layer: "session", name: "S" }]);
});

test.each<[string, [string?, string?, string?], string[]]>([
  ["no names: open", [], []],
  ["one layer", ["Deny-A"], ["deny-a"]],
  ["every layer contributes, in ladder order", ["Deny-A", "Only-B", "Deny-B"], ["deny-a", "only-b", "deny-b"]],
  ["the same name on two layers counts once", ["Deny-A", "Deny-A"], ["deny-a"]],
  ["a missing name contributes nothing", ["Ghost", "Deny-B"], ["deny-b"]],
])("the restriction: %s", (_name, names, ids) => {
  expect(resolve(...names).restriction?.profiles.map((profile) => profile.id) ?? []).toEqual(ids);
});

test("no profile found gives no restriction, and the missing name is reported without blocking", () => {
  const out = resolve(undefined, "Ghost");
  expect(out.restriction).toBeUndefined();
  expect(out.statuses).toEqual([{ layer: "agent", name: "Ghost", status: "missing" }]);
});

test("a found name reports its 12 hex revision", () => {
  expect(resolve("Deny-A").statuses[0]).toMatchObject({ layer: "type", status: "found", revision: expect.stringMatching(/^[0-9a-f]{12}$/) });
});

test.each<[string, string, [string?, string?, string?], BrowserRestrictionRule | undefined]>([
  ["union of denies: the agent's", "https://a.example", ["Deny-B", "Deny-A"], "deny"],
  ["union of denies: the type's", "https://b.example", ["Deny-B", "Deny-A"], "deny"],
  ["intersection of allows: in both", "https://c.example", ["Only-A", "Only-B"], undefined],
  ["intersection of allows: in one only", "https://a.example", ["Only-A", "Only-B"], "not_in_allow_list"],
  ["an empty allow list refuses everything", "https://c.example", [undefined, undefined, "Nothing"], "not_in_allow_list"],
  ["deny wins over allow", "https://a.example", ["Only-A", undefined, "Deny-A"], "deny"],
])("verdict: %s", (_name, origin, names, rule) => {
  expect(refuses(origin, ...names)).toBe(rule);
});

test.each(["https://a.example", "https://b.example", "https://z.example"])("a layer cannot widen: adding agent and session profiles never allows %s again", (origin) => {
  const base = refuses(origin, "Only-A");
  for (const extra of ["Deny-A", "Only-B", "Nothing", "Ghost"] as const) {
    if (base !== undefined) expect(refuses(origin, "Only-A", extra, extra)).toBeDefined();
  }
});
