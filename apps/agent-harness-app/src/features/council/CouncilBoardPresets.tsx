import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BookmarkIcon } from "lucide-react";
import { COUNCIL_ID, CouncilCollection, boardPresetSchema } from "@agent-harness/plugin-council/Ui";
import type { CouncilBoardPreset, CouncilRoster } from "@agent-harness/plugin-council/Ui";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { councilKeys, useCouncilBoardPresets } from "./useCouncil";
import { CouncilPromptRules } from "./CouncilPromptPicker";

function SaveBoardPreset({ roster, close }: { readonly roster: CouncilRoster; readonly close: () => void }) {
  const [name, setName] = useState("");
  const client = useClient();
  const queries = useQueryClient();
  const save = useMutation({
    mutationFn: async () => {
      const data = boardPresetSchema.parse({ name, roster });
      await client.pluginData.collection<CouncilBoardPreset>(COUNCIL_ID, CouncilCollection.BoardPresets).create(data, { scopeKind: "user" });
    },
    onSuccess: () => {
      close();
      void queries.invalidateQueries({ queryKey: councilKeys.boardPresets });
    },
  });
  const canSave = name.trim() !== "" && !save.isPending;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Save Council preset</DialogTitle>
          <DialogDescription>Save the current members and chair as one preset.</DialogDescription>
        </DialogHeader>
        <CouncilPromptRules />
        <label className="block space-y-1">
          <span>Preset name</span>
          <Input maxLength={80} value={name} disabled={save.isPending} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            event.stopPropagation();
            if (canSave) save.mutate();
          }} />
        </label>
        {save.isError ? <p role="alert" className="text-sm text-destructive">{messageOf(save.error)}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close} disabled={save.isPending}>Cancel</Button>
          <Button type="button" disabled={!canSave} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save preset"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CouncilBoardPresets({ roster, disabled, onLoad }: {
  readonly roster: CouncilRoster | null;
  readonly disabled: boolean;
  readonly onLoad: (roster: CouncilRoster) => void;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const presets = useCouncilBoardPresets(open);
  return (
    <>
      <DropdownMenu onOpenChange={setOpen}>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="sm" disabled={disabled} />}>
          <BookmarkIcon aria-hidden /> Presets
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
          <DropdownMenuItem disabled={roster === null} onClick={() => setSaving(true)}>Save preset…</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Load preset</DropdownMenuLabel>
            {presets.isPending ? <DropdownMenuItem disabled>Loading presets…</DropdownMenuItem>
              : presets.isError ? <DropdownMenuItem onClick={() => void presets.refetch()}>Retry loading presets</DropdownMenuItem>
                : presets.data.length === 0 ? <DropdownMenuItem disabled>No saved presets</DropdownMenuItem>
                  : presets.data.map(({ id, data }) => (
                    <DropdownMenuItem key={id} onClick={() => onLoad(data.roster)}>{data.name}</DropdownMenuItem>
                  ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {saving && roster !== null ? <SaveBoardPreset roster={roster} close={() => setSaving(false)} /> : null}
    </>
  );
}
