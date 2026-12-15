import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useReducer, useRef, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { isAgentError } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { matchesSearch } from "./Collection";
import { EditorEventKind, EditorPhase, IDLE_EDITOR, canSave, draftMatches, isOutdated, matchMembers, nameError, reduceEditor } from "./ToolGroupEditor";
import type { GroupDraft } from "./ToolGroupEditor";

// The dialog that makes or changes one custom tool group (docs/TOOL_GROUPS.md, "Tools tab"): a name, a description and the members, each a tool name or a shell pattern
// over tool names. Every transition is the reducer's (ToolGroupEditor.ts); what is drawn, and whether Save is offered, is read from its state. The preview of a pattern is
// worked out here from the tool list, the same way the host resolves it; the host stays the judge of what it accepts.

/** How many matched names a preview lists before it says how many more there are. */
const PREVIEW_NAMES = 5;

/** The words of what the draft was written against: when the refetched group or the tool list no longer says the same, the draft is outdated. */
const baseOf = (group: GroupDraft | null, toolNames: readonly string[]): string => JSON.stringify([group?.name, group?.description, group?.members, toolNames]);

function MatchNote({ matched }: { readonly matched: readonly string[] }) {
  if (matched.length === 0) {
    return <span className="text-xs text-destructive">matches no tool now</span>;
  }
  const shown = matched.slice(0, PREVIEW_NAMES).join(", ");
  return <span className="truncate text-xs text-muted-foreground">{matched.length} {matched.length === 1 ? "tool" : "tools"}: {shown}{matched.length > PREVIEW_NAMES ? `, and ${matched.length - PREVIEW_NAMES} more` : ""}</span>;
}

function Members({ members, toolNames, onRemove }: { readonly members: readonly string[]; readonly toolNames: readonly string[]; readonly onRemove: (member: string) => void }) {
  if (members.length === 0) {
    return <p className="text-xs text-muted-foreground">No member yet: add tools or a pattern below.</p>;
  }
  return (
    <ul aria-label="Members" className="flex max-h-48 flex-col gap-1 overflow-y-auto">
      {draftMatches(members, toolNames).map((one) => (
        <li key={one.member} data-member={one.member} className="flex h-(--chrome-control-height) items-center gap-2 rounded-md border px-2">
          <code className="shrink-0 font-mono text-xs">{one.member}</code>
          <span className="min-w-0 flex-1 truncate"><MatchNote matched={one.matched} /></span>
          <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${one.member}`} onClick={() => onRemove(one.member)}>Remove</Button>
        </li>
      ))}
    </ul>
  );
}

/** The registry's tools that are not members yet, searchable: one button adds one. */
function ToolPicker({ toolNames, members, onAdd }: { readonly toolNames: readonly string[]; readonly members: readonly string[]; readonly onAdd: (name: string) => void }) {
  const [search, setSearch] = useState("");
  const offered = toolNames.filter((name) => !members.includes(name) && matchesSearch(search, name, ""));
  return (
    <div className="flex flex-col gap-1">
      <Input type="search" aria-label="Search tools to add" placeholder="Search tools to add" className="h-(--chrome-control-height)" value={search} onChange={(event) => setSearch(event.target.value)} />
      <ul aria-label="Tools to add" className="flex max-h-40 flex-col overflow-y-auto">
        {offered.length === 0 ? <li className="px-1 text-xs text-muted-foreground">No tool to add.</li> : null}
        {offered.map((name) => (
          <li key={name} className="flex h-(--chrome-control-height) items-center gap-2 px-1">
            <code className="min-w-0 flex-1 truncate font-mono text-xs">{name}</code>
            <Button type="button" variant="ghost" size="sm" aria-label={`Add ${name}`} onClick={() => onAdd(name)}>Add</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A shell pattern over tool names (`browser_*`), with what it matches now shown as it is typed. */
function PatternBox({ toolNames, onAdd }: { readonly toolNames: readonly string[]; readonly onAdd: (pattern: string) => void }) {
  const [pattern, setPattern] = useState("");
  const text = pattern.trim();
  const matched = text === "" ? [] : matchMembers(text, toolNames);
  const add = (): void => {
    if (text !== "") {
      onAdd(text);
      setPattern("");
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Input aria-label="Pattern" placeholder="A pattern, such as browser_*" className="h-(--chrome-control-height) font-mono" value={pattern} onChange={(event) => setPattern(event.target.value)} onKeyDown={(event) => (event.key === "Enter" ? (event.preventDefault(), add()) : undefined)} />
        <Button type="button" variant="outline" className="h-(--chrome-control-height) shrink-0" disabled={text === ""} onClick={add}>Add pattern</Button>
      </div>
      <p aria-label="Pattern preview" role="status" className="flex min-h-4 flex-col gap-0.5">{text === "" ? null : <MatchNote matched={matched} />}</p>
    </div>
  );
}

/**
 * The editor for one group: `initial` is the group to change (null for a new one), `current` is that group as the list says now, `tools` the registry's tools.
 * The dialog is mounted while it is open and calls `onClose` when the reducer is back at Idle (saved or cancelled).
 */
export function ToolGroupEditorDialog({ initial, current, tools, onClose }: { readonly initial: GroupDraft | null; readonly current: GroupDraft | null; readonly tools: readonly string[]; readonly onClose: () => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [state, dispatch] = useReducer(reduceEditor, IDLE_EDITOR, (idle) => reduceEditor(idle, { kind: EditorEventKind.Open, group: initial }));
  const base = useRef(baseOf(initial, tools));
  // a change of the refetched group or of the tool list (the invalidation of `tool_groups.changed` brings both) outdates a draft still being written
  const seen = baseOf(initial === null ? null : current, tools);
  useEffect(() => {
    if (seen !== base.current) {
      dispatch({ kind: EditorEventKind.Outdated });
    }
  }, [seen]);
  useEffect(() => {
    if (state.phase === EditorPhase.Idle) {
      onClose();
    }
  }, [state.phase, onClose]);

  const save = useMutation({
    mutationFn: (draft: GroupDraft) => client.toolGroups.put({ ...(draft.id === null ? {} : { groupId: draft.id }), name: draft.name.trim(), description: draft.description, members: [...draft.members] }),
    onSuccess: () => {
      dispatch({ kind: EditorEventKind.Saved });
      void queries.invalidateQueries({ queryKey: keys.commands.toolGroups });
      void queries.invalidateQueries({ queryKey: keys.commands.toolsAll });
    },
    onError: (error) => dispatch({ kind: EditorEventKind.Rejected, error: { code: isAgentError(error) ? error.code : "error", message: messageOf(error) } }),
  });

  if (state.phase === EditorPhase.Idle) {
    return null;
  }
  const draft = state.draft;
  const saving = state.phase === EditorPhase.Saving;
  const change = (patch: Partial<GroupDraft>): void => dispatch({ kind: EditorEventKind.Change, patch });
  const submit = (): void => {
    if (canSave(state)) {
      dispatch({ kind: EditorEventKind.Save });
      save.mutate(draft);
    }
  };
  const taken = nameError(state);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : dispatch({ kind: EditorEventKind.Cancel }))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{draft.id === null ? "New tool group" : `Edit ${draft.name}`}</DialogTitle>
          <DialogDescription>A name for tools that belong together. A member is a tool name or a pattern such as browser_*; it is resolved against the tools mounted now.</DialogDescription>
        </DialogHeader>
        {isOutdated(state) ? <p role="status" data-slot="outdated-notice" className="rounded-md border px-2 py-1 text-xs">The tools or this group changed while you were editing. The matches shown are current: check them before you save.</p> : null}
        {state.phase === EditorPhase.Failed ? <ProblemAlert message={state.error.message} /> : null}
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Name
            <Input aria-label="Group name" aria-invalid={taken !== null} className="h-(--chrome-control-height)" maxLength={80} value={draft.name} disabled={saving} onChange={(event) => change({ name: event.target.value })} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Description
            <Textarea aria-label="Group description" rows={2} maxLength={300} value={draft.description} disabled={saving} onChange={(event) => change({ description: event.target.value })} />
          </label>
          <section aria-label="Group members" className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">Members</h3>
            <Members members={draft.members} toolNames={tools} onRemove={(member) => change({ members: draft.members.filter((one) => one !== member) })} />
            <ToolPicker toolNames={tools} members={draft.members} onAdd={(name) => change({ members: [...draft.members, name] })} />
            <PatternBox toolNames={tools} onAdd={(pattern) => change({ members: draft.members.includes(pattern) ? draft.members : [...draft.members, pattern] })} />
          </section>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => dispatch({ kind: EditorEventKind.Cancel })}>Cancel</Button>
          <Button type="button" disabled={!canSave(state)} onClick={submit}>{saving ? "Saving" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
