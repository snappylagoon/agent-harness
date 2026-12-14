import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ProblemAlert } from "@/components/ProblemAlert";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { capturePng, type CaptureManifest } from "./CaptureBytes";
type Preview = { phase: "loading" } | { phase: "failed"; message: string } | { phase: "ready"; url: string; downloadUrl: string };
type Promotion = { phase: "idle" } | { phase: "saving" } | { phase: "saved"; fileId: string } | { phase: "failed"; message: string };
function Capture({ sessionId, captureId }: { sessionId: string; captureId: string }) {
  const client = useClient(), queries = useQueryClient();
  const record = useQuery({ queryKey: keys.browser.capture(sessionId, captureId), queryFn: async ({ signal }) => { const capture = await client.browser.captures.get({ captureId }, { signal }); if (capture.sessionId !== sessionId) throw new Error("Capture is unavailable in this session."); return capture; }, retry: false });
  const [preview, setPreview] = useState<Preview>({ phase: "loading" });
  const [promotion, setPromotion] = useState<Promotion>({ phase: "idle" });
  useEffect(() => {
    const abort = new AbortController(); const urls: string[] = [];
    setPreview({ phase: "loading" });
    if (record.data && !record.isFetching && !record.isError) void (async () => {
      try {
        const download = await client.browser.captures.read({ captureId }, { signal: abort.signal });
        const data = await capturePng(download, record.data, abort.signal);
        if (abort.signal.aborted) return;
        const url = URL.createObjectURL(new Blob([data], { type: "image/png" })); urls.push(url);
        const downloadUrl = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" })); urls.push(downloadUrl);
        setPreview({ phase: "ready", url, downloadUrl });
      } catch (error) { for (const url of urls.splice(0)) URL.revokeObjectURL(url); if (!abort.signal.aborted) setPreview({ phase: "failed", message: messageOf(error) }); }
    })();
    return () => { abort.abort(); for (const url of urls) URL.revokeObjectURL(url); };
  }, [client, sessionId, captureId, record.data, record.isFetching, record.isError]);
  const promote = async (capture: CaptureManifest) => {
    if (promotion.phase === "saving") return; setPromotion({ phase: "saving" });
    try { const file = await client.browser.captures.promote({ captureId: capture.id }); if (file.sessionId !== sessionId) throw new Error("Attachment is unavailable in this session."); setPromotion({ phase: "saved", fileId: file.id }); void queries.invalidateQueries({ queryKey: keys.files.list(sessionId) }); }
    catch (error) { setPromotion({ phase: "failed", message: messageOf(error) }); }
  };
  return <section className="automation-capture-detail" aria-label="Browser capture">
    {record.isError ? <ProblemAlert message={messageOf(record.error)} /> : null}
    {record.isPending || preview.phase === "loading" && !record.isError ? <p role="status">Loading verified PNG…</p> : null}
    {preview.phase === "failed" ? <ProblemAlert message={preview.message} /> : null}
    {record.data ? <><p>{record.data.width} × {record.data.height} · {record.data.bytes.toLocaleString()} bytes</p><p className="automation-capture-hash">SHA-256 {record.data.sha256}</p>
      {preview.phase === "ready" ? <><img src={preview.url} alt="Saved browser viewport capture" onError={() => setPreview({ phase: "failed", message: "PNG preview could not be decoded." })} /><div className="automation-chrome"><a href={preview.downloadUrl} download={`${captureId}.png`}>Download PNG</a><Button variant="outline" disabled={promotion.phase === "saving" || promotion.phase === "saved"} onClick={() => void promote(record.data)}>Attach to session</Button></div></> : null}
      {promotion.phase === "saved" ? <p role="status">Attached to this session. Future model turns can use it.</p> : promotion.phase === "saving" ? <p role="status">Attaching…</p> : promotion.phase === "failed" ? <ProblemAlert message={promotion.message} /> : null}
    </> : null}
  </section>;
}
export function Captures({ sessionId }: { sessionId: string }) {
  const client = useClient();
  const list = useQuery({ queryKey: keys.browser.captures(sessionId), queryFn: async ({ signal }) => { const result = await client.browser.captures.list({ sessionId }, { signal }); if (result.items.some(capture => capture.sessionId !== sessionId)) throw new Error("Capture catalogue is unavailable in this session."); return result; }, retry: false });
  const [selected, setSelected] = useState<string | null>(null);
  return <div className="automation-layout automation-captures"><aside className="automation-catalogue" aria-label="Session browser captures"><div className="automation-script-list">
    {list.isPending ? <p role="status">Loading captures…</p> : null}{list.isError ? <ProblemAlert message={messageOf(list.error)} /> : null}
    {list.data?.items.length === 0 ? <p>No browser captures yet.</p> : null}
    {list.data?.items.map(capture => <button key={capture.id} className="automation-script" aria-pressed={selected === capture.id} onClick={() => setSelected(capture.id)}><span>PNG {capture.width} × {capture.height}</span><small>{capture.bytes.toLocaleString()} bytes</small></button>)}
  </div></aside>{selected === null ? <section className="automation-editor"><p>Select a saved browser capture.</p></section> : <Capture key={`${sessionId}:${selected}`} sessionId={sessionId} captureId={selected} />}</div>;
}
