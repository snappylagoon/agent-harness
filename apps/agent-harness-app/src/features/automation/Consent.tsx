import { useEffect, useReducer, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalization } from "@agent-harness/i18n/react";
import type { MethodResult } from "@agent-harness/client-sdk";
import { BROWSER_CONSENT_MAX_ORIGINS, BrowserConsentState, browserNavigationAuthority } from "@agent-harness/protocol/BrowserAutomation";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { Button } from "../../components/ui/button";
import { ChoiceSelect } from "../../components/ui/choice-select";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ProblemAlert } from "../../components/ProblemAlert";
import { messageOf } from "../../lib/Errors";
import { useDisplayFormat } from "../localization/DisplayFormat";
import { sortProfiles } from "../settings/BrowserProfiles";
import { loadProfileOrigins, type ProfileLoad } from "./ConsentProfile";

type Request = { sessionId: string; requestId: string; origins: string[]; screenshots: boolean; expiresAt: number };
type Mutation = { phase: "editing" } | { phase: "review"; request: Request } | { phase: "saving" } | { phase: "failed"; message: string };
type ConsentEvent = { type: "review"; request: Request } | { type: "edit" } | { type: "approve" } | { type: "revoke" } | { type: "saved" } | { type: "failed"; message: string };
function consentTransition(state: Mutation, event: ConsentEvent): Mutation {
  switch (event.type) {
    case "review": return state.phase === "saving" ? state : { phase: "review", request: event.request };
    case "edit": return state.phase === "review" ? { phase: "editing" } : state;
    case "approve": return state.phase === "review" ? { phase: "saving" } : state;
    case "revoke": return { phase: "saving" };
    case "saved": return state.phase === "saving" ? { phase: "editing" } : state;
    case "failed": return state.phase === "saving" ? { phase: "failed", message: event.message } : state;
  }
}
export function consentOrigins(text: string): string[] | null {
  try { const value = browserNavigationAuthority({ kind: "approved_origins", origins: text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean) }); return value.kind === "approved_origins" ? [...value.origins] : null; } catch { return null; }
}
export function Consent({ sessionId }: { sessionId: string }) {
  const client = useClient(), queries = useQueryClient(), { engine } = useLocalization();
  const { formatTime } = useDisplayFormat();
  const [origins, setOrigins] = useState(""), [screenshots, setScreenshots] = useState(false), [minutes, setMinutes] = useState(5);
  const [mutation, send] = useReducer(consentTransition, { phase: "editing" }), [now, setNow] = useState(Date.now);
  const list = useQuery({ queryKey: keys.browser.grants(sessionId), queryFn: async ({ signal }) => { const result = await client.browser.grants.list({ sessionId }, { signal }); if (result.items.some(row => row.sessionId !== sessionId)) throw Error(engine.t("app.browserConsent.unavailable")); return result; }, retry: false });
  const refresh = () => queries.invalidateQueries({ queryKey: keys.browser.grants(sessionId) });
  useEffect(() => { const deadlines = [...(list.data?.items ?? []), ...(mutation.phase === "review" ? [mutation.request] : [])]; const next = deadlines.filter(row => row.expiresAt > now).reduce((min, row) => Math.min(min, row.expiresAt), Infinity); if (!Number.isFinite(next)) return; const timer = setTimeout(() => setNow(Date.now()), Math.max(1, next - Date.now() + 1)); return () => clearTimeout(timer); }, [list.data, mutation, now]);
  const profiles = useQuery({ queryKey: keys.commands.browserProfiles, queryFn: async () => (await client.browserProfiles.list({})).items, retry: false });
  const [profileId, setProfileId] = useState(""), [loadResult, setLoadResult] = useState<ProfileLoad | null>(null);
  const profileRows = sortProfiles(profiles.data ?? []), profile = profileRows.find(row => row.id === profileId), denied = profile ? loadProfileOrigins(profile, "").kind === "deny_list" : false;
  const load = () => { if (!profile) return; const result = loadProfileOrigins(profile, origins); setLoadResult(result); if (result.kind === "loaded") setOrigins(result.text); };
  const saving = mutation.phase === "saving", parsed = consentOrigins(origins), available = list.isSuccess && list.data.available;
  const items = list.isSuccess ? list.data.items : [];
  const review = () => { if (parsed && available) send({ type: "review", request: { sessionId, requestId: crypto.randomUUID(), origins: parsed, screenshots, expiresAt: Date.now() + minutes * 60_000 } }); };
  const create = async () => {
    if (mutation.phase !== "review" || !available) return;
    const request = mutation.request; send({ type: "approve" });
    try { await client.browser.grants.create(request); send({ type: "saved" }); await refresh(); }
    catch (error) { send({ type: "failed", message: messageOf(error) }); await refresh(); }
  };
  const revoke = async (grant: MethodResult<"browser.grants.list">["items"][number]) => {
    send({ type: "revoke" });
    try { await client.browser.grants.revoke({ grantId: grant.id, expectedRevision: grant.revision }); send({ type: "saved" }); await refresh(); }
    catch (error) { send({ type: "failed", message: messageOf(error) }); await refresh(); }
  };
  const phaseLabel = (state: MethodResult<"browser.grants.list">["items"][number]["state"]) => { switch (state) { case BrowserConsentState.Approved: return engine.t("app.browserConsent.approved"); case BrowserConsentState.Revoked: return engine.t("app.browserConsent.revoked"); case BrowserConsentState.Expired: return engine.t("app.browserConsent.expired"); case BrowserConsentState.Unavailable: return engine.t("app.browserConsent.stale"); } };
  return <section className="automation-consent" aria-label={engine.t("app.browserConsent.tab")}>
    {list.isPending ? <p role="status">{engine.t("app.browserConsent.loading")}</p> : null}
    {list.isError ? <ProblemAlert message={messageOf(list.error)} /> : null}
    {list.isSuccess && !available ? <p role="status">{engine.t("app.browserConsent.unavailable")}</p> : null}
    {mutation.phase === "failed" ? <ProblemAlert message={mutation.message} /> : null}
    {mutation.phase === "review" ? <div role="group" aria-label={engine.t("app.browserConsent.review")}>
      <ul>{mutation.request.origins.map(origin => <li key={origin}><code>{origin}</code></li>)}</ul>
      <p>{engine.t(mutation.request.screenshots ? "app.browserConsent.yesScreenshots" : "app.browserConsent.noScreenshots")}</p>
      <p>{engine.t("app.browserConsent.expires", { time: formatTime(new Date(mutation.request.expiresAt).toISOString()) })}</p>
      <div className="automation-chrome"><Button variant="outline" onClick={() => send({ type: "edit" })}>{engine.t("app.browserConsent.cancel")}</Button><Button disabled={!available || mutation.request.expiresAt <= now} onClick={() => void create()}>{engine.t("app.browserConsent.confirm")}</Button></div>
    </div> : <form onSubmit={event => { event.preventDefault(); review(); }}>
      <label htmlFor="browser-consent-profile">{engine.t("app.browserConsent.profile")}</label>
      <ChoiceSelect id="browser-consent-profile" value={profileId} disabled={saving} onChange={(next) => { setProfileId(next); setLoadResult(null); }} options={[
        { value: "", label: engine.t("app.browserConsent.profileNone") },
        ...profileRows.map((row) => ({ value: row.id, label: row.name })),
      ]} />
      <Button type="button" variant="outline" disabled={saving || !profile || denied} onClick={load}>{engine.t("app.browserConsent.loadProfile")}</Button>
      {denied ? <p>{engine.t("app.browserConsent.loadDenyList")}</p> : null}
      {loadResult?.kind === "nothing" ? <p role="status">{engine.t("app.browserConsent.loadNothing")}</p> : null}
      {loadResult?.kind === "loaded" && loadResult.skippedWildcards > 0 ? <p role="status">{engine.t("app.browserConsent.loadSkipped", { count: loadResult.skippedWildcards })}</p> : null}
      {loadResult?.kind === "loaded" && loadResult.truncated > 0 ? <p role="status">{engine.t("app.browserConsent.loadTruncated", { count: loadResult.truncated, max: BROWSER_CONSENT_MAX_ORIGINS })}</p> : null}
      <label htmlFor="browser-consent-origins">{engine.t("app.browserConsent.origins")}</label>
      <Textarea id="browser-consent-origins" value={origins} disabled={saving} maxLength={32768} spellCheck={false} onChange={event => { setOrigins(event.target.value); setLoadResult(null); }} aria-describedby="browser-consent-origin-help" />
      <p id="browser-consent-origin-help">{engine.t("app.browserConsent.originHelp")}</p>
      <div className="flex items-center gap-3">
        <Switch id="browser-consent-screenshots" checked={screenshots} disabled={saving} onCheckedChange={setScreenshots} />
        <label htmlFor="browser-consent-screenshots">{engine.t("app.browserConsent.screenshots")}</label>
      </div>
      <label htmlFor="browser-consent-duration">{engine.t("app.browserConsent.duration")}</label>
      <ChoiceSelect id="browser-consent-duration" value={String(minutes)} disabled={saving} onChange={(next) => setMinutes(Number(next))} options={[1, 5, 10].map((count) => ({
        value: String(count), label: engine.t("app.browserConsent.minutes", { count }),
      }))} />
      {origins && !parsed ? <p role="alert">{engine.t("app.browserConsent.invalid")}</p> : null}
      <div className="automation-chrome"><Button type="submit" disabled={saving || !parsed || !available}>{engine.t("app.browserConsent.review")}</Button></div>
    </form>}
    {saving ? <p role="status">{engine.t("app.browserConsent.saving")}</p> : null}
    <p>{engine.t("app.browserConsent.limits")}</p>
    <div aria-label={engine.t("app.browserConsent.list")}>
      {list.isSuccess && items.length === 0 ? <p>{engine.t("app.browserConsent.empty")}</p> : null}
      {items.map(grant => <article key={grant.id} className="automation-consent-grant"><ul>{grant.origins.map(origin => <li key={origin}><code>{origin}</code></li>)}</ul><p>{phaseLabel(grant.state === BrowserConsentState.Approved && grant.expiresAt <= now ? BrowserConsentState.Expired : grant.state)} · {engine.t(grant.screenshots ? "app.browserConsent.yesScreenshots" : "app.browserConsent.noScreenshots")}</p><p>{engine.t("app.browserConsent.expires", { time: formatTime(new Date(grant.expiresAt).toISOString()) })}</p>{grant.state !== BrowserConsentState.Revoked ? <Button variant="destructive" disabled={saving} onClick={() => void revoke(grant)}>{engine.t("app.browserConsent.revoke")}</Button> : null}</article>)}
    </div>
  </section>;
}
