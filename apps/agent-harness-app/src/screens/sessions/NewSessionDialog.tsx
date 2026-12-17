import { useMutation } from "@tanstack/react-query";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { AiMark } from "../../features/models/AiIcon";
import { AiIconScope, iconOf } from "../../features/models/AiIcons";
import { useOfferings } from "../../features/models/Offerings";
import { notifyError, notifySuccess } from "../../lib/Toast";
import { navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "./paths";
import { useCreateSession } from "./useCreateSession";

// New session: an optional title and a model. The models
// are the enabled offerings of `models.list`, chosen in a Model Selector (a Dropdown Menu in an Input Group).

const DEFAULT_MODEL = "Default model";

export function NewSessionDialog({ onClose }: { onClose: () => void }) {
  const createSession = useCreateSession();
  const [model, setModel] = useState("");
  const [title, setTitle] = useState("");
  const models = useOfferings();
  const chosen = models.data?.find((offering) => offering.address === model);

  const create = useMutation({
    mutationFn: () => createSession({ title, model }),
    onSuccess: (created) => {
      notifySuccess("Session created");
      onClose();
      navigate(pathFor(SESSION_ROUTE, { id: created.session.id }));
    },
    onError: notifyError,
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent aria-label="New session">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>New session</DialogTitle>
            <DialogDescription>Choose a model, or leave it to the default.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="new-session-title">Title (optional)</FieldLabel>
              <Input id="new-session-title" value={title} onChange={(event) => setTitle(event.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="new-session-model">Model</FieldLabel>
              <InputGroup>
                <InputGroupInput id="new-session-model" readOnly value={chosen === undefined ? DEFAULT_MODEL : (chosen.name ?? chosen.address)} />
                <InputGroupAddon align="inline-end">
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<InputGroupButton variant="ghost" size="icon-xs" aria-label="Choose a model" />}>
                      <ChevronDownIcon />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuRadioGroup value={model} onValueChange={(value) => setModel(String(value))}>
                        <DropdownMenuRadioItem value="">{DEFAULT_MODEL}</DropdownMenuRadioItem>
                        {models.data?.map((offering) => (
                          <DropdownMenuRadioItem key={offering.address} value={offering.address}>
                            <AiMark name={offering.name ?? offering.address} {...iconOf(offering, offering.address)} scope={AiIconScope.Lab} />
                            {offering.name ?? offering.address}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </InputGroupAddon>
              </InputGroup>
              {models.isError ? <FieldDescription>The model list could not be loaded; the default model will be used.</FieldDescription> : null}
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
