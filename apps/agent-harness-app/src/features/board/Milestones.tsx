import { useState } from "react";
import type { MethodResult } from "@agent-harness/client-sdk";
import { MilestoneState } from "@agent-harness/protocol/MilestoneState";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";

import { messageOf } from "../../lib/Errors";
import { useCreateMilestone, useMilestones, useUpdateMilestone } from "./useBoard";

export type MilestoneItem = MethodResult<"milestones.list">["items"][number];

export function MilestoneSelect({ milestones, value, onChange }: { milestones: readonly MilestoneItem[]; value: string; onChange: (id: string) => void }) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      Milestone
      <NativeSelect value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">No milestone</option>
        {milestones.map(({ id, title, state }) => (
          <option value={id} key={id}>{title}{state === MilestoneState.Closed ? " (closed)" : ""}</option>
        ))}
      </NativeSelect>
    </label>
  );
}

function MilestoneRow({ milestone, onFilter }: { milestone: MilestoneItem; onFilter: (id: string) => void }) {
  const update = useUpdateMilestone();
  const closed = milestone.state === MilestoneState.Closed;
  const [title, setTitle] = useState(milestone.title);
  const input = { projectId: milestone.projectId, milestoneId: milestone.id, expectedUpdatedAt: milestone.updatedAt };
  return (
    <li className="flex flex-col gap-2 rounded-md border p-3">
      <form className="flex min-w-0 items-center gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (title.trim() !== "" && title.trim() !== milestone.title && !update.isPending) {
          update.mutate({ ...input, title: title.trim() });
        }
      }}>
        <Input aria-label={"Title for milestone " + milestone.title} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} required />
        <Button type="submit" variant="outline" size="sm" disabled={title.trim() === "" || title.trim() === milestone.title || update.isPending}>Rename</Button>
      </form>
      <p className="text-sm text-muted-foreground">{closed ? "Closed" : "Open"} ? {milestone.completed} of {milestone.total} completed</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => onFilter(milestone.id)}>View tasks</Button>
        <Button type="button" variant="outline" size="sm" disabled={update.isPending} onClick={() => update.mutate({ ...input, state: closed ? MilestoneState.Open : MilestoneState.Closed })}>
          {closed ? "Reopen milestone" : "Close milestone"}
        </Button>
      </div>
    </li>
  );
}

export function MilestonesDialog({ projectId, onClose, onFilter }: { projectId: string; onClose: () => void; onFilter: (id: string) => void }) {
  const milestones = useMilestones(projectId);
  const create = useCreateMilestone(projectId);
  const [title, setTitle] = useState("");
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Milestones</DialogTitle>
          <DialogDescription>Group project tasks and track their completion.</DialogDescription>
        </DialogHeader>
        <form className="flex items-center gap-2" onSubmit={(event) => {
          event.preventDefault();
          if (title.trim() !== "" && !create.isPending) create.mutate(title.trim(), { onSuccess: () => setTitle("") });
        }}>
          <Input aria-label="New milestone title" placeholder="Milestone title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} required />
          <Button type="submit" disabled={title.trim() === "" || create.isPending}>Create milestone</Button>
        </form>
        {milestones.isPending ? <p role="status">Loading milestones?</p> : null}
        {milestones.isError ? <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
          {messageOf(milestones.error)}
          <Button type="button" size="sm" variant="outline" onClick={() => void milestones.refetch()}>Retry</Button>
        </div> : null}
        {milestones.data?.length === 0 ? <p className="text-sm text-muted-foreground">No milestones yet.</p> : null}
        <ul className="flex flex-col gap-2">
          {milestones.data?.map((milestone) => <MilestoneRow key={milestone.id + ":" + milestone.updatedAt} milestone={milestone} onFilter={onFilter} />)}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
