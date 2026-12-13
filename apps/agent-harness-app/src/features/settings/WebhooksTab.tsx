import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SendIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { DELIVERY_LABEL, parsePatterns, stateLine, type WebhookView } from "./Webhooks";

// The Webhooks tab of the settings screen (docs/EVENT_BUS.md): the URLs that get the events of this engine, signed with a secret that is shown once, and the
// history of what was delivered to each.

function Deliveries({ id }: { id: string }) {
  const client = useClient();
  const list = useQuery({ queryKey: keys.webhooks.deliveries(id), queryFn: async () => (await client.webhooks.deliveries({ id, limit: 20 })).deliveries, retry: false });
  if (list.isError) {
    return <ProblemAlert message={messageOf(list.error)} />;
  }
  if (list.isPending) {
    return <Spinner className="size-4" />;
  }
  if (list.data.length === 0) {
    return <p className="text-sm text-muted-foreground">Nothing delivered yet. Use Test to send a ping.</p>;
  }
  return (
    <Table aria-label="Deliveries">
      <TableHeader>
        <TableRow>
          <TableHead>Status</TableHead>
          <TableHead>Code</TableHead>
          <TableHead>Duration</TableHead>
          <TableHead>Attempt</TableHead>
          <TableHead>Next attempt</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {list.data.map((delivery) => (
          <TableRow key={delivery.id} data-delivery={delivery.id} data-status={delivery.status}>
            <TableCell>{DELIVERY_LABEL[delivery.status]}</TableCell>
            <TableCell>{delivery.statusCode ?? "–"}</TableCell>
            <TableCell>{delivery.durationMs === null ? "–" : `${delivery.durationMs} ms`}</TableCell>
            <TableCell>{delivery.attempt}</TableCell>
            <TableCell className="whitespace-normal" title={delivery.error ?? undefined}>{delivery.nextAttemptAt ?? "–"}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function WebhookCard({ hook }: { hook: WebhookView }) {
  const client = useClient();
  const queries = useQueryClient();
  const [open, setOpen] = useState(false);
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: keys.webhooks.all });
  const toggle = useMutation({ mutationFn: (enabled: boolean) => client.webhooks.update({ id: hook.id, enabled }), onSettled: () => void refresh() });
  const remove = useMutation({ mutationFn: () => client.webhooks.delete({ id: hook.id }), onSettled: () => void refresh() });
  const test = useMutation({
    mutationFn: () => client.webhooks.test({ id: hook.id }),
    onSuccess: () => notifySuccess(`Sent a test to ${hook.url}`),
    onSettled: () => void refresh(),
  });
  const failed = [toggle, remove, test].find((mutation) => mutation.isError);
  return (
    <li className="rounded-md border p-3" data-webhook={hook.id} data-enabled={hook.enabled}>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 font-mono text-xs break-all">{hook.url}</code>
        <Badge variant={hook.enabled ? "secondary" : "outline"}>{stateLine(hook)}</Badge>
        <Switch aria-label={`Enabled ${hook.url}`} checked={hook.enabled} disabled={toggle.isPending} onCheckedChange={(enabled) => toggle.mutate(enabled)} />
        <Button type="button" size="sm" variant="outline" aria-label={`Test ${hook.url}`} disabled={test.isPending} onClick={() => test.mutate()}>
          <SendIcon aria-hidden="true" data-icon="inline-start" />
          Test
        </Button>
        <Button type="button" size="sm" variant="outline" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} deliveries of ${hook.url}`} onClick={() => setOpen(!open)}>
          Deliveries
        </Button>
        <Button type="button" size="sm" variant="outline" aria-label={`Delete ${hook.url}`} disabled={remove.isPending} onClick={() => remove.mutate()}>
          <Trash2Icon aria-hidden="true" data-icon="inline-start" />
          Delete
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{hook.eventTypes.join(", ")}</p>
      {failed === undefined ? null : <ProblemAlert message={messageOf(failed.error)} />}
      {open ? <div className="mt-3 border-t pt-3"><Deliveries id={hook.id} /></div> : null}
    </li>
  );
}

function AddWebhookForm({ onCreated }: { onCreated: (secret: string) => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [url, setUrl] = useState("");
  const [types, setTypes] = useState("");
  const patterns = parsePatterns(types);
  const create = useMutation({
    mutationFn: () => client.webhooks.create({ url: url.trim(), eventTypes: patterns }),
    onSuccess: async (created) => {
      setUrl("");
      setTypes("");
      onCreated(created.secret);
      await queries.invalidateQueries({ queryKey: keys.webhooks.all });
    },
  });
  return (
    <form
      aria-label="Add a webhook"
      className="mb-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (url.trim() !== "" && patterns.length > 0) {
          create.mutate();
        }
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="webhook-url">URL</FieldLabel>
          <Input id="webhook-url" value={url} placeholder="https://example.com/hook" autoComplete="off" onChange={(event) => setUrl(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="webhook-types">Event types</FieldLabel>
          <Input id="webhook-types" value={types} placeholder="turn.*, approval.**" autoComplete="off" onChange={(event) => setTypes(event.target.value)} />
          <FieldDescription>Patterns separated by commas: words, * for one word, ** for the rest.</FieldDescription>
        </Field>
      </FieldGroup>
      {create.isError ? <div className="mt-3"><ProblemAlert message={messageOf(create.error)} /></div> : null}
      <Button type="submit" className="mt-3" disabled={create.isPending || url.trim() === "" || patterns.length === 0}>
        {create.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
        Add webhook
      </Button>
    </form>
  );
}

export function WebhooksTab() {
  const client = useClient();
  const [secret, setSecret] = useState<string | null>(null);
  const list = useQuery({ queryKey: keys.webhooks.list, queryFn: async () => (await client.webhooks.list({})).subscriptions, retry: false });
  return (
    <section aria-label="Webhooks">
      <AddWebhookForm onCreated={setSecret} />
      {secret === null ? null : (
        <div role="status" aria-label="Signing secret" className="mb-4 flex items-start gap-2 rounded-md border p-3 text-sm">
          <div className="min-w-0 flex-1">
            <p>Signing secret. Copy it now: it is not shown again.</p>
            <code className="font-mono text-xs break-all" data-secret>{secret}</code>
          </div>
          <Button type="button" size="sm" variant="ghost" aria-label="Dismiss the secret" onClick={() => setSecret(null)}>
            <XIcon aria-hidden="true" />
          </Button>
        </div>
      )}
      {list.isError ? <ProblemAlert message={messageOf(list.error)} /> : null}
      {list.isPending ? <Spinner className="size-4" /> : null}
      {list.isSuccess ? (
        list.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No webhook yet. Add a URL and the event types it should get.</p>
        ) : (
          <ul className="flex flex-col gap-3" aria-label="Webhooks list">
            {list.data.map((hook) => (
              <WebhookCard key={hook.id} hook={hook} />
            ))}
          </ul>
        )
      ) : null}
    </section>
  );
}
