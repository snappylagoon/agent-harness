import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { WebhookDeliveryStatus } from "@agent-harness/client-sdk";
import { SendIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SettingsAction, SettingsStatus, SettingsTable } from "@/features/settings/SettingsTable";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { formatTime } from "../../lib/Format";
import { matchesSearch } from "./Collection";
import { CollectionToolbar, useCollectionView } from "./CollectionToolbar";
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { ScrollPages } from "./ScrollPages";
import { DetailDialog } from "../inspect/DetailDialog";
import { useDetail } from "../inspect/useDetail";
import { DELIVERY_LABEL, parsePatterns, stateLine, type WebhookView } from "./Webhooks";


type Show = (hook: WebhookView) => void;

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
    <SettingsTable aria-label="Deliveries" columns={["20%", "4rem", "5rem", "5rem", "22%", "auto"]} minWidth={38}>
      <TableHeader>
        <TableRow>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Code</TableHead>
          <TableHead className="text-right">Duration</TableHead>
          <TableHead className="text-right">Attempt</TableHead>
          <TableHead>Next attempt</TableHead>
          <TableHead>Error</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {list.data.map((delivery) => (
          <TableRow key={delivery.id} data-delivery={delivery.id} data-status={delivery.status}>
            <TableCell><SettingsStatus label={DELIVERY_LABEL[delivery.status]} tone={delivery.status === WebhookDeliveryStatus.Delivered ? "ok" : delivery.status === WebhookDeliveryStatus.Pending ? "idle" : "bad"} /></TableCell>
            <TableCell className="text-right tabular-nums">{delivery.statusCode ?? "–"}</TableCell>
            <TableCell className="text-right tabular-nums">{delivery.durationMs === null ? "–" : `${delivery.durationMs} ms`}</TableCell>
            <TableCell className="text-right tabular-nums">{delivery.attempt}</TableCell>
            <TableCell className="whitespace-normal">{delivery.nextAttemptAt ?? "–"}</TableCell>
            <TableCell className="whitespace-normal">{delivery.error ?? "–"}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </SettingsTable>
  );
}

function HookControls({ hook }: { hook: WebhookView }) {
  const client = useClient();
  const queries = useQueryClient();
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
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Switch aria-label={`Enabled ${hook.url}`} checked={hook.enabled} disabled={toggle.isPending} onCheckedChange={(enabled) => toggle.mutate(enabled)} />
        <SettingsAction icon={SendIcon} label="Test" variant="outline" aria-label={`Test ${hook.url}`} disabled={test.isPending} onClick={() => test.mutate()} />
        <SettingsAction icon={Trash2Icon} label="Delete" variant="outline" aria-label={`Delete ${hook.url}`} disabled={remove.isPending} onClick={() => remove.mutate()} />
      </div>
      {failed === undefined ? null : <ProblemAlert message={messageOf(failed.error)} />}
    </>
  );
}

function UrlButton({ hook, onShow }: { hook: WebhookView; onShow: Show }) {
  return (
    <button type="button" className="text-left font-mono text-xs font-medium break-all hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => onShow(hook)}>
      {hook.url}
    </button>
  );
}

function WebhooksTable({ hooks, onShow }: { hooks: readonly WebhookView[]; onShow: Show }) {
  return (
    <SettingsTable aria-label="Webhooks list" columns={["35%", "19%", "auto", "8rem"]} actions minWidth={38}>
      <TableHeader>
        <TableRow>
          <TableHead>URL</TableHead>
          <TableHead>State</TableHead>
          <TableHead>Event types</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {hooks.map((hook) => (
          <TableRow key={hook.id} data-webhook={hook.id} data-enabled={hook.enabled} onActivate={() => onShow(hook)}>
            <TableCell className="max-w-80 align-top whitespace-normal"><UrlButton hook={hook} onShow={onShow} /></TableCell>
            <TableCell><SettingsStatus label={stateLine(hook)} tone={hook.enabled ? "ok" : hook.disabledReason === null ? "idle" : "bad"} /></TableCell>
            <TableCell className="align-top text-xs whitespace-normal text-muted-foreground">{hook.eventTypes.join(", ")}</TableCell>
            <TableCell className="align-top"><HookControls hook={hook} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </SettingsTable>
  );
}

function WebhooksGrid({ hooks, onShow }: { hooks: readonly WebhookView[]; onShow: Show }) {
  return (
    <CollectionGrid aria-label="Webhooks grid">
      {hooks.map((hook) => (
        <CollectionCard key={hook.id} data-webhook={hook.id} data-enabled={hook.enabled} onActivate={() => onShow(hook)}>
          <UrlButton hook={hook} onShow={onShow} />
          <div><Badge variant={hook.enabled ? "secondary" : "outline"}>{stateLine(hook)}</Badge></div>
          <p className="text-xs text-muted-foreground">{hook.eventTypes.join(", ")}</p>
          <div className="mt-auto"><HookControls hook={hook} /></div>
        </CollectionCard>
      ))}
    </CollectionGrid>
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
  const queries = useQueryClient();
  const [secret, setSecret] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [view, setView] = useCollectionView("webhooks");
  const detail = useDetail<string>();
  const list = useQuery({ queryKey: keys.webhooks.list, queryFn: async () => (await client.webhooks.list({})).subscriptions, retry: false });
  const all = list.data ?? [];
  const shown = all.filter((hook) => matchesSearch(search, hook.url, hook.eventTypes.join(" ")));
  const open = all.find((hook) => hook.id === detail.shown) ?? null;
  const show: Show = (hook) => detail.show(hook.id);
  return (
    <section aria-label="Webhooks" className="flex flex-col">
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
      <CollectionToolbar noun="webhooks" search={search} onSearch={setSearch} view={view} onView={setView} onRefresh={() => void queries.invalidateQueries({ queryKey: keys.webhooks.all })} refreshing={list.isFetching} />
      {list.isError ? <ProblemAlert message={messageOf(list.error)} /> : null}
      {list.isPending ? <Spinner className="size-4" /> : null}
      {list.isSuccess ? (
        all.length === 0 ? (
          <p className="text-sm text-muted-foreground">No webhook yet. Add a URL and the event types it should get.</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No webhook matches.</p>
        ) : (
          <ScrollPages items={shown} resetKey={search}>
            {(visible) => (view === "list" ? <WebhooksTable hooks={visible} onShow={show} /> : <WebhooksGrid hooks={visible} onShow={show} />)}
          </ScrollPages>
        )
      ) : null}
      <DetailDialog
        open={open !== null}
        onOpenChange={(next) => (next ? undefined : detail.hide())}
        title={open?.url ?? ""}
        badges={open === null ? undefined : <Badge variant={open.enabled ? "secondary" : "outline"}>{stateLine(open)}</Badge>}
        fields={open === null ? [] : [
          { label: "Id", value: open.id, mono: true, copy: true },
          { label: "Created", value: formatTime(open.createdAt) },
          { label: "URL", value: open.url, mono: true, copy: true, wide: true },
          { label: "Event types", value: open.eventTypes.join(", "), mono: true, wide: true },
          { label: "Secret reference", value: open.secretRef, mono: true },
          { label: "Enabled", value: open.enabled ? "Yes" : open.disabledReason === null ? "No" : `No: ${open.disabledReason}` },
          { label: "Recent deliveries", value: <Deliveries id={open.id} />, wide: true },
        ]}
      />
    </section>
  );
}
