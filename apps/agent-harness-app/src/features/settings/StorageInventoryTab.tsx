import type { StorageInventorySummary } from "@agent-harness/client-sdk";
import { assertNever } from "@agent-harness/client-sdk";
import { useLocalization } from "@agent-harness/i18n/react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useDisplayFormat } from "../localization/DisplayFormat";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { InventoryPhase, inventoryState } from "./StorageInventoryState";
import { StorageInventorySources } from "./StorageInventorySources";
import type { InventoryState } from "./StorageInventoryState";

function useInventoryText() {
  const { engine } = useLocalization();
  const t = engine.t;
  return {
    t,
    categories: {
      transient: t("app.settings.storage.transient"), cache: t("app.settings.storage.cache"),
      diagnostic: t("app.settings.storage.diagnostic"), persistent: t("app.settings.storage.persistent"),
      sensitive: t("app.settings.storage.sensitive"), unknown: t("app.settings.storage.unknown"),
    },
    reasons: {
      unknown_producer: t("app.settings.storage.unknownProducer"),
      protected_classification: t("app.settings.storage.protectedClassification"),
      keep_policy: t("app.settings.storage.keepPolicy"),
      within_retention: t("app.settings.storage.withinRetention"),
      invalid_metadata: t("app.settings.storage.invalidMetadata"),
      unsafe_root: t("app.settings.storage.unsafeRoot"), missing_root: t("app.settings.storage.missingRoot"),
      linked_path: t("app.settings.storage.linkedPath"), unreadable: t("app.settings.storage.unreadable"),
      unsupported_type: t("app.settings.storage.unsupportedType"), excluded: t("app.settings.storage.excluded"),
      depth_limit: t("app.settings.storage.depthLimit"), not_configured: t("app.settings.storage.notConfigured"),
      entry_limit: t("app.settings.storage.entryLimit"), time_limit: t("app.settings.storage.timeLimit"),
      cancelled: t("app.settings.storage.cancelled"),
    },
    areas: {
      session_data: t("app.settings.storage.sessionData"), tenant_data: t("app.settings.storage.tenantData"),
      unapproved_roots: t("app.settings.storage.unapprovedRoots"),
    },
  };
}

function Notice({ state }: { state: InventoryState }) {
  const { t } = useInventoryText();
  switch (state.phase) {
    case InventoryPhase.Idle: return <p role="status">{t("app.settings.storage.idle")}</p>;
    case InventoryPhase.Loading: return <p role="status">{t("app.settings.storage.loading")}</p>;
    case InventoryPhase.Failed: return <p role="alert">{t("app.settings.storage.failed")}</p>;
    case InventoryPhase.Refreshing: return <p role="status">{t("app.settings.storage.refreshing")}</p>;
    case InventoryPhase.Stale: return <p role="alert">{t("app.settings.storage.stale")}</p>;
    case InventoryPhase.Ready: return <p role="status">{t("app.settings.storage.snapshot")}</p>;
    default: return assertNever(state, "storage inventory state");
  }
}

function Snapshot({ snapshot }: { snapshot: StorageInventorySummary }) {
  const { t, categories, reasons, areas } = useInventoryText();
  const format = useDisplayFormat();
  const daysFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 21 });
  const bytes = (value: number | null) => value === null ? t("app.settings.storage.unavailable") : format.formatBytes(value);
  return <div className="flex flex-col gap-4">
    <p className="text-sm text-muted-foreground">{t("app.settings.storage.generated", { at: format.formatTime(new Date(snapshot.generatedAtMs).toISOString()) })}</p>
    {snapshot.status === "partial" ? <div role="status" className="rounded-lg border p-3 text-sm">
      <p className="font-medium">{t("app.settings.storage.partial")}</p>
      <p>{t("app.settings.storage.partialHelp")}</p>
      {snapshot.stopReason === null ? null : <p>{reasons[snapshot.stopReason]}</p>}
    </div> : <p className="text-sm">{t("app.settings.storage.complete")}</p>}
    <SettingsGroup>
      <SettingsRow label={t("app.settings.storage.observed")} description={t("app.settings.storage.logicalBytes")}>
        <span>{bytes(snapshot.totals.observedBytes)}</span>
      </SettingsRow>
      <SettingsRow label={t("app.settings.storage.eligible")} description={t("app.settings.storage.candidateHelp")}>
        <span>{t("app.settings.storage.fileBytes", { count: snapshot.totals.candidateFiles, bytes: bytes(snapshot.totals.candidateBytes) })}</span>
      </SettingsRow>
      <SettingsRow label={t("app.settings.storage.protected")}>
        <span>{t("app.settings.storage.fileCount", { count: snapshot.totals.protectedFiles })}</span>
      </SettingsRow>
    </SettingsGroup>
    <StorageInventorySources sources={snapshot.sources} />
    <Table>
      <caption className="py-2 text-start text-sm text-muted-foreground">{t("app.settings.storage.categories")}</caption>
      <TableHeader><TableRow>
        <TableHead scope="col">{t("app.settings.storage.category")}</TableHead>
        <TableHead scope="col">{t("app.settings.storage.observed")}</TableHead>
        <TableHead scope="col">{t("app.settings.storage.eligible")}</TableHead>
        <TableHead scope="col">{t("app.settings.storage.protected")}</TableHead>
        <TableHead scope="col">{t("app.settings.storage.retention")}</TableHead>
      </TableRow></TableHeader>
      <TableBody>{snapshot.categories.map(category => <TableRow key={category.classification}>
        <TableHead scope="row">{categories[category.classification]}</TableHead>
        <TableCell>{t("app.settings.storage.fileBytes", { count: category.files, bytes: bytes(category.observedBytes) })}</TableCell>
        <TableCell>{t("app.settings.storage.fileBytes", { count: category.candidateFiles, bytes: bytes(category.candidateBytes) })}</TableCell>
        <TableCell>
          <p>{t("app.settings.storage.fileCount", { count: category.protectedFiles })}</p>
          <ul className="mt-1 space-y-1 text-xs text-muted-foreground">{category.protectionReasons.map(reason => <li key={reason.reason}>
            {t("app.settings.storage.reasonCount", { reason: reasons[reason.reason], count: reason.files })}
          </li>)}</ul>
        </TableCell>
        <TableCell className="whitespace-normal">
          <p>{t("app.settings.storage.retentionCounts", { keep: category.retention.keepFiles, age: category.retention.ageBasedFiles, expired: category.retention.expiredFiles })}</p>
          {category.retentionDays === undefined
            ? <p className="text-xs text-muted-foreground">{t("app.settings.storage.durationUnavailable")}</p>
            : category.retentionDays.length === 0
              ? <p className="text-xs text-muted-foreground">{t("app.settings.storage.noAgePolicy")}</p>
              : <ul className="mt-1 text-xs text-muted-foreground">{category.retentionDays.map(days => <li key={days}>{t("app.settings.storage.durationDays", { days, value: daysFormat.format(days) })}</li>)}</ul>}
        </TableCell>
      </TableRow>)}</TableBody>
    </Table>
    <p className="text-xs text-muted-foreground">{t("app.settings.storage.retentionHelp")}</p>
    {snapshot.categories.every(category => category.files === 0) ? <p>{t("app.settings.storage.empty")}</p> : null}
    {snapshot.issues.length === 0 ? null : <section aria-label={t("app.settings.storage.issues")} className="text-sm">
      <h4 className="font-medium">{t("app.settings.storage.issues")}</h4>
      <ul className="mt-1 space-y-1">{snapshot.issues.map(issue => <li key={issue.reason}>{t("app.settings.storage.reasonCount", { reason: reasons[issue.reason], count: issue.count })}</li>)}</ul>
    </section>}
    {snapshot.excludedAreas.length === 0 ? null : <section aria-label={t("app.settings.storage.outOfScope")} className="text-sm">
      <h4 className="font-medium">{t("app.settings.storage.outOfScope")}</h4>
      <ul className="mt-1 space-y-1">{snapshot.excludedAreas.map(area => <li key={area}>{areas[area]}</li>)}</ul>
    </section>}
  </div>;
}

export function StorageInventoryTab() {
  const client = useClient();
  const { t } = useInventoryText();
  const query = useQuery({
    queryKey: keys.storage.inventory,
    queryFn: ({ signal }) => client.getStorageInventory({ signal }),
    enabled: false,
    networkMode: "always",
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const state = inventoryState(query);
  const busy = state.phase === InventoryPhase.Loading || state.phase === InventoryPhase.Refreshing;
  const retry = state.phase === InventoryPhase.Failed || state.phase === InventoryPhase.Stale;
  return <SettingsCategory title={t("app.settings.storage.title")} description={t("app.settings.storage.help")}>
    <SettingsGroup>
      <SettingsRow label={t("app.settings.storage.preview")} description={t("app.settings.storage.noDelete")}>
        <Button variant="outline" disabled={busy} onClick={() => void query.refetch({ cancelRefetch: false })}>
          {retry ? t("app.settings.storage.retry") : t("app.settings.storage.refresh")}
        </Button>
      </SettingsRow>
    </SettingsGroup>
    <div className="flex flex-col gap-4 text-sm">
      <Notice state={state} />
      <div aria-busy={busy}>{"snapshot" in state ? <Snapshot snapshot={state.snapshot} /> : null}</div>
    </div>
  </SettingsCategory>;
}
