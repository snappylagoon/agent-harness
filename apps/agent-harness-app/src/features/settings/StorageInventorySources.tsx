import type { StorageInventorySource } from "@agent-harness/client-sdk";
import { useLocalization } from "@agent-harness/i18n/react";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDisplayFormat } from "../localization/DisplayFormat";

export function StorageInventorySources({ sources }: { sources: readonly StorageInventorySource[] | undefined }) {
  const { engine } = useLocalization();
  const t = engine.t;
  const format = useDisplayFormat();
  if (sources === undefined || sources.length === 0) return <p className="text-sm text-muted-foreground">{t("app.settings.storage.sourceFallback")}</p>;
  const names: Record<StorageInventorySource["id"], string> = {
    speech_models: t("app.settings.storage.speechModels"),
    host_diagnostics: t("app.settings.storage.hostDiagnostics"),
    tool_output: t("app.settings.storage.toolOutput"),
    session_jsonl: t("app.settings.storage.sessionJsonl"),
    provenance: t("app.settings.storage.provenance"),
    checkpoint_cache: t("app.settings.storage.checkpointCache"),
  };
  const statuses: Record<StorageInventorySource["status"], string> = {
    complete: t("app.settings.storage.sourceComplete"), partial: t("app.settings.storage.sourcePartial"),
    protected: t("app.settings.storage.sourceProtected"), unavailable: t("app.settings.storage.unavailable"),
  };
  const reasons: Record<NonNullable<StorageInventorySource["reason"]>, string> = {
    not_configured: t("app.settings.storage.notConfigured"), tenant_isolation: t("app.settings.storage.tenantIsolation"),
    owner_unavailable: t("app.settings.storage.ownerUnavailable"), selection_limit: t("app.settings.storage.selectionLimit"),
    scan_incomplete: t("app.settings.storage.scanIncomplete"), keep_policy: t("app.settings.storage.keepPolicy"),
    unattributed_excluded: t("app.settings.storage.unattributedExcluded"),
  };
  return <section aria-label={t("app.settings.storage.sourceCoverage")} className="flex flex-col gap-2">
    <p className="text-sm text-muted-foreground">{t("app.settings.storage.sourceHelp")}</p>
    <Table>
      <caption className="py-2 text-start text-sm text-muted-foreground">{t("app.settings.storage.sourceCoverage")}</caption>
      <TableHeader><TableRow>
        <TableHead scope="col">{t("app.settings.storage.source")}</TableHead>
        <TableHead scope="col">{t("app.settings.storage.sourceStatus")}</TableHead>
        <TableHead scope="col">{t("app.settings.storage.observedFiles")}</TableHead>
        <TableHead scope="col">{t("app.settings.storage.observed")}</TableHead>
      </TableRow></TableHeader>
      <TableBody>{sources.map(source => <TableRow key={source.id}>
        <TableHead scope="row">{names[source.id]}</TableHead>
        <TableCell className="whitespace-normal">
          <p>{statuses[source.status]}</p>
          {source.reason === null ? null : <p className="text-xs text-muted-foreground">{reasons[source.reason]}</p>}
          {source.id === "session_jsonl" || source.id === "provenance" || source.id === "checkpoint_cache"
            ? <p className="text-xs text-muted-foreground">{t("app.settings.storage.manualData")}</p> : null}
        </TableCell>
        <TableCell>{source.files === null ? t("app.settings.storage.unavailable") : t("app.settings.storage.fileCount", { count: source.files })}</TableCell>
        <TableCell>{source.observedBytes === null || source.status === "partial" || source.status === "unavailable"
          ? t("app.settings.storage.unavailable") : format.formatBytes(source.observedBytes)}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
  </section>;
}
