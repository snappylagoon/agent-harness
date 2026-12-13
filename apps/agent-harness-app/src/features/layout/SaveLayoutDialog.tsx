import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { notifySuccess } from "../../lib/Toast";
import { SAVED_LAYOUTS_MAX } from "./Constants";
import { getLayout } from "./LayoutStore";
import type { LayoutScope } from "./Layout";
import { nameProblem } from "./SavedLayouts";
import { saveLayoutAs } from "./SavedLayoutsStore";

// The small dialog of "Layout: save as ...": one name. It keeps the arrangement of the groups (not the panes) under that name, for this project or for the global layout. A name already
// used is replaced; past the limit the reason is shown in place.

export const SAVE_LAYOUT_TEXT = {
  title: "Save layout as",
  description: `Keeps the arrangement of the panes, not what is in them. At most ${SAVED_LAYOUTS_MAX} per project; a name already used is replaced.`,
  name: "Name",
  save: "Save",
  cancel: "Cancel",
} as const;

export function SaveLayoutDialog({ scope, onClose }: { scope: LayoutScope | null; onClose: () => void }) {
  return (
    <Dialog open={scope !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>{scope === null ? null : <SaveForm key={`${scope.kind}:${scope.id}`} scope={scope} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function SaveForm({ scope, onClose }: { scope: LayoutScope; onClose: () => void }) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const found = nameProblem(text);
        if (found !== null) {
          setProblem(found);
          return;
        }
        const result = saveLayoutAs(scope, text, getLayout(scope));
        if (result.ok) {
          notifySuccess(`Layout "${text.trim()}" saved`);
          onClose();
        } else {
          setProblem(result.reason);
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>{SAVE_LAYOUT_TEXT.title}</DialogTitle>
        <DialogDescription>{SAVE_LAYOUT_TEXT.description}</DialogDescription>
      </DialogHeader>
      <Field data-invalid={problem !== null}>
        <FieldLabel htmlFor="save-layout-name">{SAVE_LAYOUT_TEXT.name}</FieldLabel>
        <Input id="save-layout-name" autoFocus autoComplete="off" value={text} aria-invalid={problem !== null} onChange={(event) => setText(event.target.value)} />
        {problem !== null ? <FieldError>{problem}</FieldError> : null}
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {SAVE_LAYOUT_TEXT.cancel}
        </Button>
        <Button type="submit">{SAVE_LAYOUT_TEXT.save}</Button>
      </DialogFooter>
    </form>
  );
}
