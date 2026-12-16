import { describe, expect, test } from "bun:test";

import { BrowserProfileErrorCode } from "../../packages/core/src/BrowserProfiles";
import {
  type BrowserProfileEditorState, type BrowserProfileEvent, BrowserProfileEventKind as K, canSave, CLOSED_BROWSER_PROFILE_EDITOR as closed, draftErrors,
  emptyAllowListWarning, emptyProfileDraft, isOpen, nameClash, OutdatedReason, outdatedNotice, type ProfileDraft, previewUrl, reduceBrowserProfileEditor,
} from "@agent-harness/app/features/settings/BrowserProfileEditor";

// The profile editor as a transition table (one row per state and event), then the draft checks and the URL preview.

const draft: ProfileDraft = { name: "News", description: "", mode: "deny_list", patterns: "ads.example.com\n*.tracker.net" };
const target = { id: "news", revision: "aaaaaaaaaaaa" };
const blank = { ...draft, name: "  " };
const taken = { code: BrowserProfileErrorCode.NameTaken, message: "name taken" };

const fresh: BrowserProfileEditorState = { kind: "new", draft };
const editing: BrowserProfileEditorState = { kind: "editing", target, draft };
const outdated: BrowserProfileEditorState = { kind: "outdated", target, draft, reason: OutdatedReason.Changed };
const saving: BrowserProfileEditorState = { kind: "saving", target, draft };
const savingNew: BrowserProfileEditorState = { kind: "saving", target: null, draft };
const failed: BrowserProfileEditorState = { kind: "failed", target, draft, error: taken };
const failedNew: BrowserProfileEditorState = { kind: "failed", target: null, draft, error: taken };
const source = { ...target, name: "News", description: "", mode: "deny_list" as const, patterns: ["ads.example.com", "*.tracker.net"] };
const patch = { name: "Net" };
const changed = { ...draft, name: "Net" };

describe("the editor's transitions", () => {
  test.each<[what: string, from: BrowserProfileEditorState, event: BrowserProfileEvent, to: BrowserProfileEditorState]>([
    ["open_new from closed", closed, { kind: K.OpenNew }, { kind: "new", draft: emptyProfileDraft() }],
    ["open_new over an edit starts over", editing, { kind: K.OpenNew }, { kind: "new", draft: emptyProfileDraft() }],
    ["open_new while saving is ignored", saving, { kind: K.OpenNew }, saving],
    ["open_edit carries the id and revision", closed, { kind: K.OpenEdit, profile: source }, editing],
    ["open_edit clears an outdated mark", outdated, { kind: K.OpenEdit, profile: source }, editing],
    ["open_edit while saving is ignored", saving, { kind: K.OpenEdit, profile: source }, saving],
    ["change a new draft", fresh, { kind: K.Change, patch }, { kind: "new", draft: changed }],
    ["change an edit", editing, { kind: K.Change, patch }, { kind: "editing", target, draft: changed }],
    ["change keeps the outdated mark", outdated, { kind: K.Change, patch }, { ...outdated, draft: changed } as BrowserProfileEditorState],
    ["change from failed goes back to editing", failed, { kind: K.Change, patch }, { kind: "editing", target, draft: changed }],
    ["change from failed on a new draft goes back to new", failedNew, { kind: K.Change, patch }, { kind: "new", draft: changed }],
    ["change when closed is ignored", closed, { kind: K.Change, patch }, closed],
    ["change while saving is ignored", saving, { kind: K.Change, patch }, saving],
    ["save a new draft", fresh, { kind: K.Save }, savingNew],
    ["save an edit", editing, { kind: K.Save }, saving],
    ["save an outdated draft", outdated, { kind: K.Save }, saving],
    ["retry from failed", failed, { kind: K.Save }, saving],
    ["save with a blank name is refused", { kind: "new", draft: blank }, { kind: K.Save }, { kind: "new", draft: blank }],
    ["save when closed is ignored", closed, { kind: K.Save }, closed],
    ["save while saving is ignored", saving, { kind: K.Save }, saving],
    ["saved closes", saving, { kind: K.Saved }, closed],
    ["a stale saved when closed is ignored", closed, { kind: K.Saved }, closed],
    ["a stale saved while editing is ignored", editing, { kind: K.Saved }, editing],
    ["a stale saved in failed is ignored", failed, { kind: K.Saved }, failed],
    ["rejected keeps the draft and the target", saving, { kind: K.Rejected, error: taken }, failed],
    ["rejected for a new draft", savingNew, { kind: K.Rejected, error: taken }, failedNew],
    ["a stale rejected while editing is ignored", editing, { kind: K.Rejected, error: taken }, editing],
    ["a stale rejected when closed is ignored", closed, { kind: K.Rejected, error: taken }, closed],
    ["cancel closes an edit", editing, { kind: K.Cancel }, closed],
    ["cancel closes a failed draft", failed, { kind: K.Cancel }, closed],
    ["cancel when closed stays closed", closed, { kind: K.Cancel }, closed],
    ["outdated marks an edit", editing, { kind: K.Outdated, reason: OutdatedReason.Changed }, outdated],
    ["outdated: the profile vanished", editing, { kind: K.Outdated, reason: OutdatedReason.Removed }, { ...outdated, reason: OutdatedReason.Removed } as BrowserProfileEditorState],
    ["outdated does not touch a new draft", fresh, { kind: K.Outdated, reason: OutdatedReason.Changed }, fresh],
    ["outdated when closed is ignored", closed, { kind: K.Outdated, reason: OutdatedReason.Changed }, closed],
    ["outdated while saving is ignored", saving, { kind: K.Outdated, reason: OutdatedReason.Changed }, saving],
  ])("%s", (_what, from, event, to) => {
    expect(reduceBrowserProfileEditor(from, event)).toEqual(to);
  });

  test("what the state shows", () => {
    expect(isOpen(closed)).toBe(false);
    expect(isOpen(failed)).toBe(true);
    expect(nameClash(failed)).toBe("name taken");
    expect(nameClash(editing)).toBeNull();
    expect(outdatedNotice(outdated)).toContain("changed");
    expect(outdatedNotice({ ...outdated, reason: OutdatedReason.Removed } as BrowserProfileEditorState)).toContain("removed");
    expect(outdatedNotice(editing)).toBeNull();
  });
});

describe("the draft checks", () => {
  test.each<[what: string, patch: Partial<ProfileDraft>, valid: boolean, field: "name" | "description" | "patterns" | null]>([
    ["a good draft", {}, true, null],
    ["a blank name", { name: "   " }, false, "name"],
    ["a name with no letter or digit", { name: "--" }, false, "name"],
    ["a name that is too long", { name: "a".repeat(81) }, false, "name"],
    ["a description that is too long", { description: "a".repeat(301) }, false, "description"],
    ["a pattern with a scheme", { patterns: "https://a.com" }, false, "patterns"],
    ["an IP address", { patterns: "10.0.0.1" }, false, "patterns"],
    ["a bare star", { patterns: "*" }, false, "patterns"],
    ["no pattern in a deny list", { patterns: "" }, true, null],
    ["blank lines are ignored", { patterns: "\n a.com \n\n" }, true, null],
  ])("%s", (_what, change, valid, field) => {
    const next = { ...draft, ...change };
    expect(canSave({ kind: "new", draft: next })).toBe(valid);
    const errors = draftErrors(next);
    expect(Object.entries(errors).filter(([, text]) => text !== null).map(([key]) => key)).toEqual(field === null ? [] : [field]);
  });

  test("a malformed pattern is named in the message", () => {
    expect(draftErrors({ ...draft, patterns: "ok.com\nhttp://bad.com" }).patterns).toContain("http://bad.com");
  });

  test.each([
    ["allow list, no pattern", { mode: "allow_list" as const, patterns: "" }, true],
    ["allow list with a pattern", { mode: "allow_list" as const, patterns: "a.com" }, false],
    ["deny list, no pattern", { mode: "deny_list" as const, patterns: "" }, false],
  ])("empty allow list warning: %s", (_what, change, warn) => {
    expect(emptyAllowListWarning({ ...draft, ...change })).toBe(warn);
  });
});

describe("the URL preview", () => {
  const allow: ProfileDraft = { ...draft, mode: "allow_list", patterns: "docs.example.com\n*.good.org" };
  test.each<[what: string, draft: ProfileDraft, url: string, verdict: string, rule: string]>([
    ["deny list: a named host", draft, "https://ads.example.com/x", "refused", "denied"],
    ["deny list: a subdomain of a wildcard", draft, "https://a.b.tracker.net/", "refused", "denied"],
    ["deny list: the root of a wildcard is not named", draft, "https://tracker.net/", "allowed", "allowed"],
    ["deny list: any other public site", draft, "https://example.com", "allowed", "allowed"],
    ["allow list: a named host", allow, "https://docs.example.com/a", "allowed", "allowed"],
    ["allow list: another host", allow, "https://example.com", "refused", "not_in_allow_list"],
    ["localhost is always refused", draft, "http://localhost:3000", "refused", "public_origin"],
    ["an IP address is always refused, even if the allow list names it", { ...allow, patterns: "good.org" }, "http://192.168.1.1", "refused", "public_origin"],
    ["a file URL is always refused", draft, "file:///etc/passwd", "refused", "public_origin"],
    ["not a URL", draft, "no url", "invalid", "not_a_url"],
    ["bad patterns give no answer", { ...draft, patterns: "http://x" }, "https://example.com", "invalid", "bad_patterns"],
  ])("%s", (_what, from, url, verdict, rule) => {
    expect(previewUrl(from, url)).toMatchObject({ verdict, rule });
  });
});
