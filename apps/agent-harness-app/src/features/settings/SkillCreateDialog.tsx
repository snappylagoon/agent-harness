import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { checkSkillForm, skillMdOf } from "./Skills";
import type { SkillForm } from "./Skills";


export type SkillCreateDialogProps = {
  readonly start: SkillForm;
  readonly taken?: readonly string[];
  readonly onClose: () => void;
  readonly onSaved: (name: string) => void;
};

export function SkillCreateDialog({ start, taken = [], onClose, onSaved }: SkillCreateDialogProps) {
  const client = useClient();
  const [form, setForm] = useState<SkillForm>(start);
  const [touched, setTouched] = useState(false);
  const errors = checkSkillForm(form, taken);
  const save = useMutation({
    mutationFn: async () => {
      const name = form.name.trim();
      const description = form.description.trim();
      const body = form.body.trim();
      return await client.skills.put({ name, skillMd: skillMdOf(name, description, body), files: {} });
    },
    onSuccess: (out) => {
      notifySuccess(`Saved $${out.skill.name}.`);
      onSaved(out.skill.name);
    },
  });
  const edit = (patch: Partial<SkillForm>): void => {
    setTouched(true);
    setForm((now) => ({ ...now, ...patch }));
  };
  const submit = (): void => {
    setTouched(true);
    if (errors.length === 0) {
      save.mutate();
    }
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent scrollable data-document-dialog="" className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New skill</DialogTitle>
          <DialogDescription>
            Reference it as $name (or /s:name) in the composer, or let the model load it with its skills tool when a request fits the description.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <form
            aria-label="Skill form"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="skill-name">Name</FieldLabel>
                <Input id="skill-name" value={form.name} placeholder="code-review" disabled={save.isPending} onChange={(event) => edit({ name: event.target.value })} />
                <FieldDescription>Lowercase words joined by single hyphens. Reference it as $name in the composer.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="skill-description">Description</FieldLabel>
                <Input id="skill-description" value={form.description} placeholder="When and how to use this skill" disabled={save.isPending} onChange={(event) => edit({ description: event.target.value })} />
                <FieldDescription>One line. Shown in the composer and in the model's skills listing.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="skill-body">Instructions</FieldLabel>
                <Textarea id="skill-body" rows={8} value={form.body} disabled={save.isPending} onChange={(event) => edit({ body: event.target.value })} />
                <FieldDescription>The Markdown instructions loaded when the skill is used.</FieldDescription>
              </Field>
            </FieldGroup>
          </form>
          {touched && errors.length > 0 ? (
            <ul className="text-sm text-destructive" role="alert" aria-label="Problems in the skill">
              {errors.map((one) => (
                <li key={one}>{one}</li>
              ))}
            </ul>
          ) : null}
          {save.isError ? <ProblemAlert message={messageOf(save.error)} /> : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" disabled={save.isPending || errors.length > 0} onClick={submit}>
            {save.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
            Save skill
          </Button>
          <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
