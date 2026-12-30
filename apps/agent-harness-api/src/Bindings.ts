import type { CommandHolds, GitTargetInput } from "@agent-harness/host";
import { AiErrorCode } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { selfEditJobStatus } from "@agent-harness/host";
import { PresenceClientBound } from "@agent-harness/notifications";
import { SessionFeedbackTrust } from "@agent-harness/sessions";
import { Scope, SearchMode, WireErrorCode, pluginDataOpenApi, protocolRange, toOpenApi } from "@agent-harness/protocol";

import { ZIP_LIMITS } from "@agent-harness/plugin-marketplace";
import { assigneeFilterOf, issuePage, issueView, offsetOf } from "./Issues";
import { batchView, fileMetaView, hitPage, jsonParam, reactionInput, reactionOf, recordPage, recordView, subscribePluginData } from "./PluginData";
import { lineageView, projectView } from "./Projects";
import { activeView, bodyBytes, clusterView, commandRunView, mcpServerWire, queueItemView, contextView, dateOf, descriptionView, doctorView, fileUnitsView, importedView, memoryHitsView, messageOf, pageOf, sessionTraceView, traceSpansView, transcriptTurnView, turnCallsView } from "./Adapters";
import { scopeAllows } from "./Auth";
import { Download, Lines } from "./Context";
import type { ByteRange, CallContext } from "./Context";
import { ApiError } from "./Errors";
import { requireEventScopes, subscribeEvents } from "./EventsStream";
import { watchPresence } from "./PresenceWatch";
import { hostEvents } from "./Streams";
import type { StreamItem } from "./Streams";
import { followSpeech } from "./Speech";
import { attachTerminal, shellView, watchTerminals } from "./Terminals";
import { watchApprovals, watchJobs, watchMemory, watchSessions, watchUi } from "./Watches";


export type Params = Record<string, any>;

export type Binding = (c: CallContext, p: Params) => unknown;

export type StreamBinding = (c: CallContext, p: Params) => AsyncGenerator<StreamItem, void, undefined>;

const who = (c: CallContext) => c.caller.caller;
const gitTarget = (target: Params): GitTargetInput => (typeof target["sessionId"] === "string" ? { sessionId: target["sessionId"] } : { projectId: target["projectId"], ...(target["workspace"] === undefined ? {} : { workspace: target["workspace"] }) });
const labelCaller = (c: CallContext) => {
  if (c.caller.tenant !== c.host.tenant) throw ApiError.fromBody({ code: AiErrorCode.LabelNotFound, message: "no label in this scope", details: null });
  return who(c);
};
const automationCaller = (c: CallContext, code: typeof AiErrorCode.AutomationResourceNotFound | typeof AiErrorCode.BrowserResourceNotFound = AiErrorCode.AutomationResourceNotFound) => {
  if (c.caller.tenant !== c.host.tenant) throw ApiError.fromBody({ code, message: code === AiErrorCode.BrowserResourceNotFound ? "browser resource not found" : "automation resource not found", details: null });
  return who(c);
};

const REQUIRES_SCOPE: Readonly<Record<Parameters<CommandHolds>[0], string>> = { view: Scope.SessionsRead, run: Scope.TurnsRun, admin: Scope.SessionsWrite };
const tokenHolds = (c: CallContext) => (requires: Parameters<CommandHolds>[0]): boolean => scopeAllows(c.caller.scopes, REQUIRES_SCOPE[requires]);

function resolveRange(range: ByteRange, size: number): { readonly start: number; readonly end: number } | null {
  const start = range.suffix === undefined ? (range.start ?? 0) : Math.max(0, size - range.suffix);
  const end = range.suffix === undefined ? Math.min(range.end ?? size - 1, size - 1) : size - 1;
  return (range.suffix ?? 1) === 0 || start >= size || end < start ? null : { start, end };
}

async function readFileBytes(c: CallContext, p: Params): Promise<Download> {
  const asked = { caller: who(c), fileId: p.fileId as string };
  const whole = await c.host.readFile(asked);
  const { file } = whole;
  if (c.range === undefined) {
    return new Download(whole.stream, file.mediaType, file.name, file.bytes, null);
  }
  const range = resolveRange(c.range, file.bytes);
  if (range === null) {
    await whole.stream.cancel().catch(() => undefined);
    throw new ApiError(WireErrorCode.RangeNotSatisfiable, `the file has ${file.bytes} bytes`, { size: file.bytes });
  }
  if (range.start === 0 && range.end === file.bytes - 1) {
    return new Download(whole.stream, file.mediaType, file.name, file.bytes, range);
  }
  await whole.stream.cancel().catch(() => undefined);
  const part = await c.host.readFile({ ...asked, range: { start: range.start, end: range.end + 1 } });
  return new Download(part.stream, file.mediaType, file.name, file.bytes, range);
}

async function readPluginFile(c: CallContext, p: Params): Promise<Download> {
  const { meta, stream } = await c.host.pluginDataFileGet({ caller: who(c), plugin: p.plugin as string, collection: p.collection as string, id: p.id as string, field: p.field as string, scopeKind: p.scopeKind as string | undefined, scopeId: p.scopeId as string | undefined });
  if (c.range === undefined) {
    return new Download(stream, meta.mediaType, meta.name, meta.bytes, null);
  }
  const range = resolveRange(c.range, meta.bytes);
  if (range === null) {
    await stream.cancel().catch(() => undefined);
    throw new ApiError(WireErrorCode.RangeNotSatisfiable, `the file has ${meta.bytes} bytes`, { size: meta.bytes });
  }
  return new Download(range.start === 0 && range.end === meta.bytes - 1 ? stream : byteRangeOf(stream, range.start, range.end + 1), meta.mediaType, meta.name, meta.bytes, range);
}

function byteRangeOf(stream: ReadableStream<Uint8Array>, start: number, end: number): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  let at = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || at >= end) {
          controller.close();
          await reader.cancel().catch(() => undefined);
          return;
        }
        const from = Math.max(start - at, 0);
        const to = Math.min(end - at, value.byteLength);
        at += value.byteLength;
        if (to > from) {
          controller.enqueue(value.subarray(from, to));
          if (at >= end) {
            controller.close();
            await reader.cancel().catch(() => undefined);
          }
          return;
        }
      }
    },
    cancel: async () => await reader.cancel().catch(() => undefined),
  });
}

function afterSeqOf(after: unknown): number {
  const seq = Number(after);
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new ApiError(WireErrorCode.InvalidParams, "`after` is the last seq the client has: a whole number from 0", { after });
  }
  return seq;
}

function afterDepthOf(cursor: unknown): number | undefined {
  if (cursor === undefined) {
    return undefined;
  }
  const depth = Number(cursor);
  if (!Number.isSafeInteger(depth) || depth < 0) {
    throw new ApiError(WireErrorCode.InvalidCursor, "the cursor is one a page of this list gave", { cursor });
  }
  return depth;
}

function beforeOf(cursor: unknown): Date | undefined {
  if (cursor === undefined) {
    return undefined;
  }
  const at = new Date(String(cursor));
  if (Number.isNaN(at.getTime())) {
    throw new ApiError(WireErrorCode.InvalidCursor, "the cursor is one a page of this list gave", { cursor });
  }
  return at;
}

const feedbackOf = (c: CallContext, p: Params) => ({
  caller: who(c),
  sessionId: p.sessionId as string,
  turnId: p.turnId as string,
  messageId: p.messageId as string | undefined,
  attribution: { surface: p.surface as string },
});

const feedbackReviewOf = (p: Params) => ({
  ...(p.comment === undefined ? {} : { comment: p.comment as string | null }),
  ...(p.preferredResponse === undefined ? {} : { preferredResponse: p.preferredResponse as string | null }),
  ...(p.score === undefined ? {} : { score: p.score as number | null }),
  ...(p.flagged === undefined ? {} : { flagged: p.flagged as boolean }),
});

async function primedLines(source: AsyncGenerator<unknown, void, undefined>): Promise<Lines> {
  const first = await source.next();
  return new Lines(
    (async function* lines() {
      try {
        if (first.done !== true) {
          yield first.value;
          yield* source;
        }
      } finally {
        await source.return(undefined).catch(() => undefined);
      }
    })(),
  );
}

function followFeed(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  const after = afterSeqOf(p.after);
  const input = { caller: who(c), sessionId: p.sessionId as string, turnId: p.turnId as string, afterSeq: after, includeDeltas: p.includeDeltas as boolean, detail: "summary" as const };
  return (async function* feed() {
    const lines = c.host.followTurn(input)[Symbol.asyncIterator]();
    let aborted: (() => void) | null = null;
    const stop = new Promise<"stop">((resolve) => {
      aborted = () => resolve("stop");
      c.signal?.addEventListener("abort", aborted, { once: true });
    });
    let cursor = String(after);
    try {
      for (;;) {
        const next = await Promise.race([lines.next(), stop]);
        if (next === "stop" || next.done === true) {
          return;
        }
        const seq = next.value.e["seq"];
        cursor = typeof seq === "number" ? String(seq) : cursor;
        yield { cursor, event: next.value, end: next.value.e["kind"] === "feed.end" };
      }
    } finally {
      if (aborted !== null) {
        c.signal?.removeEventListener("abort", aborted);
      }
      void lines.return?.(undefined)?.catch(() => undefined);
    }
  })();
}

export const HOST_BINDINGS: Readonly<Record<string, Binding>> = {
  "browser.actions.pending": async (c, p) => ({ items: await c.host.pendingBrowserActions({ caller: automationCaller(c), sessionId: p.sessionId, ...(p.limit === undefined ? {} : { limit: p.limit }) }) }),
  "computer.controller.bind": (c, p) => c.host.bindComputerController({ caller: automationCaller(c), controllerInstanceId: p.controllerInstanceId, controllerEpoch: p.controllerEpoch }),
  "computer.controller.unbind": (c, p) => c.host.unbindComputerController({ caller: automationCaller(c), controllerInstanceId: p.controllerInstanceId }),
  "computer.actions.pending": async (c, p) => ({ items: await c.host.pendingComputerActions({ caller: automationCaller(c), sessionId: p.sessionId, ...(p.limit === undefined ? {} : { limit: p.limit }) }) }),
  "computer.actions.claim": (c, p) => c.host.claimComputerAction({ caller: automationCaller(c), actionId: p.actionId, controllerInstanceId: p.controllerInstanceId, controllerEpoch: p.controllerEpoch }),
  "computer.actions.receipt": (c, p) => c.host.submitComputerReceipt({ caller: automationCaller(c), actionId: p.actionId, receipt: p.receipt }),
  "computer.takeover.report": (c, p) => c.host.reportComputerTakeover({ caller: automationCaller(c), targetId: p.targetId, reason: p.reason, ...(p.targetEpoch === undefined ? {} : { targetEpoch: p.targetEpoch }) }),
  "computer.captures.upload": (c, p) => c.host.uploadComputerCapture({ caller: automationCaller(c), actionId: p.actionId, controllerInstanceId: p.controllerInstanceId, controllerEpoch: p.controllerEpoch, artifactId: p.artifactId, dataBase64: p.dataBase64 }),
  "computer.consent.screenshots": (c, p) => c.host.setComputerScreenshotConsent({ caller: automationCaller(c), enabled: p.enabled }),
  "computer.status": (c, p) => c.host.computerStatus({ caller: automationCaller(c), ...(p.sessionId === undefined ? {} : { sessionId: p.sessionId }) }),
  "computer.grants.revoke": (c, p) => c.host.revokeComputerGrant({ caller: automationCaller(c), grantId: p.grantId, expectedRevision: p.expectedRevision }),
  "computer.resume": (c, p) => c.host.resumeComputerTarget({ caller: automationCaller(c), targetId: p.targetId }),
  "browser.grants.list": (c, p) => c.host.listBrowserGrants({ caller: automationCaller(c, AiErrorCode.BrowserResourceNotFound), sessionId: p.sessionId }),
  "browser.grants.create": (c, p) => c.host.createBrowserGrant({ caller: automationCaller(c, AiErrorCode.BrowserResourceNotFound), sessionId: p.sessionId, requestId: p.requestId, origins: p.origins, screenshots: p.screenshots, expiresAt: p.expiresAt }),
  "browser.grants.revoke": (c, p) => c.host.revokeBrowserGrant({ caller: automationCaller(c, AiErrorCode.BrowserResourceNotFound), grantId: p.grantId, expectedRevision: p.expectedRevision }),
  "browser.captures.get": (c, p) => c.host.getBrowserCapture({ caller: automationCaller(c), captureId: p.captureId }),
  "browser.captures.list": (c, p) => c.host.listBrowserCaptures({ caller: automationCaller(c), sessionId: p.sessionId }),
  "browser.captures.read": async (c, p) => {
    const read = await c.host.readBrowserCapture({ caller: automationCaller(c), captureId: p.captureId });
    return new Download(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(read.data); controller.close(); } }), "application/octet-stream", `${read.capture.id}.png`, read.data.byteLength, null);
  },
  "browser.captures.promote": (c, p) => c.host.promoteBrowserCapture({ caller: automationCaller(c), captureId: p.captureId }),
  "self_edit.create": async (c, p) => selfEditJobStatus(await c.host.createSelfEditJob({ caller: who(c), requestId: p.requestId, sessionId: p.sessionId, issueId: p.issueId, target: p.target, authorization: p.authorization, deadline: p.deadline })),
  "self_edit.status": async (c, p) => selfEditJobStatus(await c.host.getSelfEditJob({ caller: who(c), jobId: p.jobId })),
  "self_edit.cancel": async (c, p) => selfEditJobStatus(await c.host.cancelSelfEditJob({ caller: who(c), jobId: p.jobId, commandId: p.commandId, expectedRevision: p.expectedRevision })),
  "self_edit.retry": async (c, p) => selfEditJobStatus(await c.host.retrySelfEditJob({ caller: who(c), jobId: p.jobId, commandId: p.commandId, expectedRevision: p.expectedRevision })),
  "automation.scripts.create": (c, p) => c.host.createAutomationScript({ caller: automationCaller(c), sessionId: p.sessionId, name: p.name, source: p.source, manifest: p.manifest }),
  "automation.scripts.update": (c, p) => c.host.updateAutomationScript({ caller: automationCaller(c), scriptId: p.scriptId, expectedRevision: p.expectedRevision, name: p.name, source: p.source, manifest: p.manifest }),
  "automation.scripts.get": (c, p) => c.host.getAutomationScript({ caller: automationCaller(c), scriptId: p.scriptId, ...(p.revision === undefined ? {} : { revision: p.revision }) }),
  "automation.scripts.list": (c, p) => c.host.listAutomationScripts({ caller: automationCaller(c), sessionId: p.sessionId, ...(p.limit === undefined ? {} : { limit: p.limit }), ...(p.cursor === undefined ? {} : { cursor: p.cursor }) }),
  "automation.scripts.delete": (c, p) => c.host.deleteAutomationScript({ caller: automationCaller(c), scriptId: p.scriptId, expectedRevision: p.expectedRevision }),
  "automation.grants.request": (c, p) => c.host.requestAutomationGrant({ caller: automationCaller(c), sessionId: p.sessionId, requestId: p.requestId, scriptId: p.scriptId, revision: p.revision, inputs: p.inputs, target: p.target, policy: p.policy, sensitiveTraceRequested: p.sensitiveTraceRequested, expiresAt: p.expiresAt }),
  "automation.grants.get": (c, p) => c.host.getAutomationGrant({ caller: automationCaller(c), grantId: p.grantId }),
  "automation.grants.list": (c, p) => c.host.listAutomationGrants({ caller: automationCaller(c), sessionId: p.sessionId, ...(p.limit === undefined ? {} : { limit: p.limit }) }),
  "automation.grants.decide": (c, p) => c.host.decideAutomationGrant({ caller: automationCaller(c), grantId: p.grantId, expectedRevision: p.expectedRevision, decision: p.decision, allowSensitiveCapture: p.allowSensitiveCapture }),
  "automation.grants.revoke": (c, p) => c.host.revokeAutomationGrant({ caller: automationCaller(c), grantId: p.grantId, expectedRevision: p.expectedRevision }),
  "automation.runs.start": (c, p) => c.host.startAutomationRun({ caller: automationCaller(c), sessionId: p.sessionId, requestId: p.requestId, grantId: p.grantId, inputs: p.inputs }),
  "automation.runs.get": (c, p) => c.host.getAutomationRun({ caller: automationCaller(c), runId: p.runId }),
  "automation.runs.list": (c, p) => c.host.listAutomationRuns({ caller: automationCaller(c), sessionId: p.sessionId, ...(p.limit === undefined ? {} : { limit: p.limit }), ...(p.cursor === undefined ? {} : { cursor: p.cursor }) }),
  "automation.runs.cancel": (c, p) => c.host.cancelAutomationRun({ caller: automationCaller(c), runId: p.runId, expectedRevision: p.expectedRevision }),
  "automation.runs.retry": (c, p) => c.host.retryAutomationRun({ caller: automationCaller(c), runId: p.runId, requestId: p.requestId, grantId: p.grantId, inputs: p.inputs }),
  "automation.artifacts.list": (c, p) => c.host.listAutomationArtifacts({ caller: automationCaller(c), runId: p.runId }),
  "automation.artifacts.get": (c, p) => c.host.getAutomationArtifact({ caller: automationCaller(c), artifactId: p.artifactId }),
  "automation.artifacts.read": async (c, p) => {
    const artifact = await c.host.getAutomationArtifact({ caller: automationCaller(c), artifactId: p.artifactId });
    if (artifact.sensitive && !scopeAllows(c.caller.scopes, Scope.TracesRead)) throw new ApiError(WireErrorCode.ForbiddenScope, "sensitive artifact reads require traces:read");
    const read = await c.host.readAutomationArtifact({ caller: automationCaller(c), artifactId: p.artifactId });
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(read.data); controller.close(); } });
    return new Download(stream, "application/octet-stream", read.artifact.name, read.data.byteLength, null);
  },
  "automation.artifacts.promote": (c, p) => c.host.promoteAutomationArtifact({ caller: automationCaller(c), artifactId: p.artifactId }),
  "meta.health": (c) => {
    if (c.server.closing()) {
      throw new ApiError(WireErrorCode.ShuttingDown, "the server is stopping");
    }
    return { status: "ok", version: c.server.version, buildId: c.server.buildId };
  },
  "meta.whoami": (c) => ({ caller: who(c), tenant: c.caller.tenant }),
  "meta.info": async (c) => {
    const [report, env] = await Promise.all([c.host.doctor(), c.host.env()]);
    const description = c.host.describe();
    return {
      protocol: protocolRange,
      serverVersion: c.server.version,
      buildId: c.server.buildId,
      features: {
        embedding: description.embedding,
        files: description.files,
        extractors: description.extractors,
        searchModes: SearchMode.options,
        trace: env.trace !== null,
        feed: env.feed !== null,
        terminals: description.terminals,
        eventTypes: Object.values(EventType),
      },
      describe: descriptionView(description, scopeAllows(c.caller.scopes, Scope.ConfigAdmin)),
      doctor: { warnings: report.warnings, missing: report.missing },
    };
  },

  "sessions.create": async (c, p) => {
    const made = await c.host.createSession({ ...p, caller: who(c), tenant: c.caller.tenant });
    c.status = made.created ? 201 : 200;
    return made;
  },
  "sessions.get": (c, p) => c.host.getSession({ caller: who(c), sessionId: p.sessionId }),
  "sessions.list": (c, p) => c.host.listSessions({ ...p, caller: who(c), createdFrom: dateOf(p.createdFrom), createdTo: dateOf(p.createdTo) } as never),
  "sessions.update": (c, p) => c.host.updateSession({ ...p, caller: who(c) } as never),
  "sessions.settings.get": async (c, p) => ({ settings: await c.host.getSessionSettings({ caller: who(c), sessionId: p.sessionId, version: p.version }) }),
  "sessions.settings.versions": (c, p) => c.host.listSessionSettingsVersions({ caller: who(c), sessionId: p.sessionId }),
  "sessions.settings.restore": (c, p) => c.host.restoreSessionSettings({ caller: who(c), sessionId: p.sessionId, version: p.version, expectedVersion: p.expectedVersion }),
  "sessions.settings.diff": (c, p) => c.host.diffSessionSettings({ caller: who(c), sessionId: p.sessionId, from: p.from, to: p.to }),
  "sessions.settings.update": (c, p) => c.host.updateSessionSettings({ ...p, caller: who(c) } as never),
  "sessions.agent.get": (c, p) => c.host.getSessionAgent({ caller: who(c), sessionId: p.sessionId }),
  "sessions.agent.bind": (c, p) => c.host.bindSessionAgent({ caller: who(c), sessionId: p.sessionId, agentId: p.agent }),
  "sessions.agent.unbind": (c, p) => c.host.unbindSessionAgent({ caller: who(c), sessionId: p.sessionId }),
  "sessions.agent.history": (c, p) => c.host.listSessionAgentHistory({ caller: who(c), sessionId: p.sessionId }),
  "sessions.delete": (c, p) => c.host.deleteSession({ caller: who(c), sessionId: p.sessionId }),
  "sessions.branch_from_message": (c, p) => c.host.branchFromMessage({ ...p, caller: who(c) } as never),
  "sessions.regenerate": (c, p) => c.host.startRegenerate({ ...p, caller: who(c) } as never),
  "sessions.edit_and_regenerate": (c, p) => c.host.startEdit({ ...p, caller: who(c), message: messageOf(p.message) } as never),
  "sessions.subagents": async (c, p) => pageOf(await c.host.listSubagentSessions({ caller: who(c), sessionId: p.sessionId, projectId: p.projectId })),
  "sessions.delegates": async (c, p) => pageOf(await c.host.listSubagentSessions({ caller: who(c), sessionId: p.sessionId, projectId: p.projectId })),
  "sessions.activity": async (c) => ({ items: await c.host.listSessionActivity({ caller: who(c) }) }),
  "sessions.attention": async (c, p) => ({
    items: await c.host.listSessionAttention({ caller: who(c), projectId: p.projectId, noProject: p.noProject, topLevel: p.topLevel }),
  }),
  "sessions.mark_seen": async (c, p) => {
    const seen = await c.host.markSessionSeen({ caller: who(c), sessionId: p.sessionId });
    return { sessionId: seen.sessionId, viewedAt: seen.viewedAt };
  },
  "sessions.children": async (c, p) => pageOf(await c.host.listSubAgentSessions({ caller: who(c), sessionId: p.sessionId, turnId: p.turnId })),
  "sessions.timelines": (c, p) => c.host.listTimelines({ caller: who(c), sessionId: p.sessionId }),
  "sessions.transcript": async (c, p) => {
    const depth = afterDepthOf(p.cursor);
    const newest = p.order === "desc";
    const out = await c.host.getTranscript({ caller: who(c), sessionId: p.sessionId, timelineId: p.timelineId, ...(newest ? { newestFirst: true, beforeDepth: depth ?? null } : { afterDepth: depth }), limit: p.limit, tail: p.tail });
    const next = newest ? out.nextBeforeDepth : out.nextAfterDepth;
    return { timeline: out.timeline, items: out.items.map((item) => transcriptTurnView(item, { lean: p.lean === true })), nextCursor: next === null ? null : String(next) };
  },
  "sessions.summaries.list": (c, p) => c.host.listSummaries({ caller: who(c), sessionId: p.sessionId, timelineId: p.timelineId }),
  "sessions.workspace.get": (c, p) => c.host.sessionWorkspace({ caller: who(c), sessionId: p.sessionId }),
  "sessions.project.get": (c, p) => c.host.getSessionProject({ caller: who(c), sessionId: p.sessionId }),
  "sessions.project.unbind": (c, p) => c.host.unbindSessionProject({ caller: who(c), sessionId: p.sessionId }),
  "sessions.operations.list": async (c, p) => {
    const out = await c.host.listOperationRuns({ caller: who(c), sessionId: p.sessionId, aspect: p.aspect, operation: p.operation, status: p.status, turnId: p.turnId, limit: p.limit, before: beforeOf(p.cursor) });
    return { items: out.items, nextCursor: out.nextBefore === null ? null : out.nextBefore.toISOString() };
  },
  "sessions.operations.get": (c, p) => c.host.getOperationRun({ caller: who(c), sessionId: p.sessionId, runId: p.runId }),
  "sessions.operations.run": (c, p) => c.host.runSessionOperation({ caller: who(c), sessionId: p.sessionId, operation: p.operation, timelineId: p.timelineId, input: p.input }),
  "sessions.export": (c, p) => c.host.exportSession({ caller: who(c), sessionId: p.sessionId, timelineId: p.timelineId, format: p.format, name: p.name }),
  "sessions.context.measure": async (c, p) => contextView(await c.host.measureContext({ caller: who(c), sessionId: p.sessionId, timelineId: p.timelineId })),
  "sessions.inspect": (c, p) => c.host.inspectSession({ caller: who(c), sessionId: p.sessionId, timelineId: p.timelineId }),
  "sessions.prompt_snapshot.get": (c, p) => c.host.getPromptSnapshot({ caller: who(c), sessionId: p.sessionId, digest: p.digest }),
  "sessions.usage": (c, p) => c.host.sessionUsage({ caller: who(c), sessionId: p.sessionId }),

  "operations.catalogue": (c) => c.host.operationCatalogue(),

  "tokens.count": (c, p) => c.host.countTokens({ texts: p.texts }),

  "model_catalogue.read": (c, p) => c.host.modelCatalogueRead({ kind: p.kind, id: p.id }),
  "model_catalogue.apply": (c, p) => c.host.modelCatalogueApply({ ops: p.ops }),
  "model_catalogue.test": (c, p) => c.host.modelCatalogueTest({ provider: p.provider, link: p.link }),

  "turns.start": (c, p) => c.host.startTurn({ ...p, caller: who(c), message: messageOf(p.message) } as never),
  "turns.steer": (c, p) => c.host.steer({ ...p, caller: who(c), message: messageOf(p.message) } as never),
  "turns.queue.list": async (c, p) => {
    const out = await c.host.listQueue({ caller: who(c), sessionId: p.sessionId, all: p.all, limit: p.limit });
    return { items: out.items.map((request) => queueItemView(request, out.lease, who(c).id)), nextCursor: null, depth: out.depth };
  },
  "turns.queue.withdraw": async (c, p) => {
    const out = await c.host.withdrawRequest({ caller: who(c), sessionId: p.sessionId, requestId: p.requestId });
    return { request: queueItemView(out.request, null, who(c).id), withdrawn: out.withdrawn };
  },
  "turns.queue.promote": async (c, p) => {
    const out = await c.host.promoteRequest({ caller: who(c), sessionId: p.sessionId, requestId: p.requestId });
    return { request: queueItemView(out.request, null, who(c).id) };
  },
  "turns.queue.move": (c, p) => c.host.moveQueued({ caller: who(c), sessionId: p.sessionId, requestId: p.requestId, beforeRequestId: p.beforeRequestId }),
  "turns.queue.edit.begin": async (c, p) => {
    const out = await c.host.beginQueueEdit({ caller: who(c), sessionId: p.sessionId, requestId: p.requestId, leaseId: p.leaseId });
    const lease = { requestId: out.request.id, holder: who(c).id, expiresAt: out.expiresAt };
    return { leaseId: out.leaseId, expiresAt: out.expiresAt, request: queueItemView(out.request, lease, who(c).id) };
  },
  "turns.queue.edit.commit": async (c, p) => {
    const out = await c.host.commitQueueEdit({ caller: who(c), sessionId: p.sessionId, requestId: p.requestId, leaseId: p.leaseId, message: p.message });
    return { request: queueItemView(out.request, null, who(c).id), turn: out.turn };
  },
  "turns.queue.edit.cancel": (c, p) => c.host.cancelQueueEdit({ caller: who(c), sessionId: p.sessionId, requestId: p.requestId, leaseId: p.leaseId }),
  "turns.queue.resolve": async (c, p) => {
    const out = await c.host.resolveSteerDelivery({
      caller: who(c),
      sessionId: p.sessionId,
      requestId: p.requestId,
      attemptId: p.attemptId,
      resolution: p.resolution,
      acknowledgeDuplicateRisk: p.acknowledgeDuplicateRisk,
    });
    return {
      request: queueItemView(out.request, null, who(c).id),
      replacement: out.replacement === null ? null : queueItemView(out.replacement, null, who(c).id),
      resolution: out.resolution,
      created: out.created,
      turn: out.turn,
    };
  },
  "commands.list": async (c, p) => pageOf((await c.host.listCommands({ caller: who(c), sessionId: p.sessionId, holds: tokenHolds(c) })).items),
  "commands.run": async (c, p) => commandRunView(await c.host.runCommand({ caller: who(c), sessionId: p.sessionId, command: p.command, arguments: p.arguments, confirmed: p.confirmed, holds: tokenHolds(c) })),
  "user_prompts.list": async (c, p) => pageOf((await c.host.listUserPrompts({ caller: who(c), sessionId: p.sessionId })).items),
  "user_prompts.get": async (c, p) => ({ prompt: await c.host.getUserPrompt({ caller: who(c), promptId: p.promptId }) }),
  "user_prompts.save": async (c, p) => ({ prompt: await c.host.saveUserPrompt({ caller: who(c), text: p.text, ...(p.promptId === undefined ? {} : { promptId: p.promptId }) }) }),
  "user_prompts.delete": (c, p) => c.host.deleteUserPrompt(p.promptId),
  "user_prompts.import": (c, p) => c.host.importUserPrompt({ caller: who(c), text: p.text, save: p.save }),
  "user_prompts.export": (c, p) => c.host.exportUserPrompt(p.promptId),
  "skills.list": async (c, p) => pageOf((await c.host.listSkills({ caller: who(c), sessionId: p.sessionId })).items),
  "skills.get": async (c, p) => ({ skill: await c.host.getSkill(p.name, { caller: who(c), sessionId: p.sessionId }) }),
  "skills.export": (c, p) => c.host.exportSkill(p.name, p.format),
  "skills.put": (c, p) => c.host.putSkill({ name: p.name, skillMd: p.skillMd, files: p.files, ...(p.expectedRevision === undefined ? {} : { expectedRevision: p.expectedRevision }), ...(p.note === undefined ? {} : { note: p.note }), ...(p.previousName === undefined ? {} : { previousName: p.previousName }), caller: who(c) }),
  "versions.keys": (c, p) => c.host.versionKeys({ kind: p.kind, ...(p.prefix === undefined ? {} : { prefix: p.prefix }), ...(p.cursor === undefined ? {} : { cursor: p.cursor }), ...(p.limit === undefined ? {} : { limit: p.limit }) }),
  "versions.list": (c, p) => c.host.listVersions({ kind: p.kind, key: p.key, ...(p.cursor === undefined ? {} : { cursor: p.cursor }), ...(p.limit === undefined ? {} : { limit: p.limit }) }),
  "versions.get": (c, p) => c.host.getVersion({ kind: p.kind, key: p.key, version: p.version }),
  "versions.diff": (c, p) => c.host.diffVersions({ kind: p.kind, key: p.key, ...(p.from === undefined ? {} : { from: p.from }), ...(p.to === undefined ? {} : { to: p.to }) }),
  "versions.restore": (c, p) => c.host.restoreVersion({ kind: p.kind, key: p.key, version: p.version, ...(p.expectedVersion === undefined ? {} : { expectedVersion: p.expectedVersion }), ...(p.note === undefined ? {} : { note: p.note }), caller: who(c) }),
  "versions.purge": (c, p) => c.host.purgeVersion({ kind: p.kind, key: p.key, version: p.version }),
  "tools.get": async (c, p) => ({ tool: await c.host.getTool(p.name) }),
  "agents.list": (c) => pageOf(c.host.listAgents().items),
  "agents.get": (c, p) => ({ agent: c.host.getAgent(p.agentId) }),
  "agents.save": (c, p) => c.host.saveAgent({ ...(p.yaml === undefined ? {} : { yaml: p.yaml }), ...(p.definition === undefined ? {} : { definition: p.definition }), ...(p.agentId === undefined ? {} : { agentId: p.agentId }), scope: p.scope, ...(p.expectedRevision === undefined ? {} : { expectedRevision: p.expectedRevision }), ...(p.note === undefined ? {} : { note: p.note }), caller: who(c) }),
  "agents.delete": (c, p) => c.host.deleteAgent(p.agentId),
  "agents.import": (c, p) => c.host.importAgent({ ...(p.yaml === undefined ? {} : { yaml: p.yaml }), ...(p.definition === undefined ? {} : { definition: p.definition }), save: p.save, scope: p.scope }),
  "agents.export": (c, p) => c.host.exportAgent(p.agentId, p.includeSkills),
  "tools.list": async (c, p) => pageOf((await c.host.listTools({ caller: who(c), sessionId: p.sessionId })).items),
  "browser_profiles.list": async (c) => pageOf((await c.host.listBrowserProfiles()).items),
  "browser_profiles.get": (c, p) => c.host.getBrowserProfile(p.profileId),
  "browser_profiles.put": (c, p) => c.host.putBrowserProfile({ caller: who(c), ...(p.profileId === undefined ? {} : { profileId: p.profileId }), name: p.name, description: p.description, mode: p.mode, patterns: p.patterns }),
  "browser_profiles.delete": (c, p) => c.host.deleteBrowserProfile(p.profileId, who(c)),
  "computer_profiles.list": async (c) => pageOf((await c.host.listComputerProfiles()).items),
  "computer_profiles.get": (c, p) => c.host.getComputerProfile(p.profileId),
  "computer_profiles.put": (c, p) => c.host.putComputerProfile({ caller: who(c), ...(p.profileId === undefined ? {} : { profileId: p.profileId }), name: p.name, description: p.description, mode: p.mode, patterns: p.patterns }),
  "computer_profiles.delete": (c, p) => c.host.deleteComputerProfile(p.profileId, who(c)),
  "tool_groups.list": async (c, p) => pageOf((await c.host.listToolGroups({ caller: who(c), sessionId: p.sessionId })).items),
  "tool_groups.put": (c, p) => c.host.putToolGroup({ caller: who(c), ...(p.groupId === undefined ? {} : { groupId: p.groupId }), name: p.name, description: p.description, members: p.members }),
  "tool_groups.delete": (c, p) => c.host.deleteToolGroup(p.groupId),
  "plugins.list": (c) => pageOf(c.host.listPlugins().items),
  "ui.contributions.list": (c, p) => c.host.listUi((scope) => scopeAllows(c.caller.scopes, scope), { ...(p["includePreview"] === undefined ? {} : { includePreview: p["includePreview"] }), ...(p["safe"] === undefined ? {} : { safe: p["safe"] }) }),
  "ui.plugins.list": (c) => c.host.listUiPlugins(),
  "ui.plugins.validate": (c, p) => c.host.validateUiPlugin(p["path"] === undefined ? { files: p["files"] } : { path: p["path"] }),
  "ui.plugins.install": (c, p) => c.host.installUiPlugin({ ...(p["path"] === undefined ? { files: p["files"] } : { path: p["path"] }), status: p["status"], acceptRisk: p["acceptRisk"] }, { id: who(c).id, source: "api" }),
  "ui.plugins.set_status": (c, p) => c.host.setUiPluginStatus({ id: p["id"], status: p["status"] }, { id: who(c).id, source: "api" }),
  "plugins.set_enabled": (c, p) => c.host.setPluginEnabled({ id: p["id"], enabled: p["enabled"] }),
  "plugins.reset": (c, p) => c.host.resetPlugin({ id: p["id"] }),
  "plugins.grants.approve": (c, p) => c.host.approvePluginGrant({ caller: who(c), id: p["id"], capability: p["capability"], ...(p["confirmationId"] === undefined ? {} : { confirmationId: p["confirmationId"] }), ...(p["expiry"] === undefined ? {} : { expiry: p["expiry"] }) }),
  "plugins.grants.deny": (c, p) => c.host.denyPluginGrant({ caller: who(c), id: p["id"], capability: p["capability"] }),
  "plugins.grants.revoke": (c, p) => c.host.revokePluginGrant({ caller: who(c), id: p["id"], capability: p["capability"] }),
  "plugins.kill": (c, p) => c.host.killPluginFor({ caller: who(c), id: p["id"] }),
  "plugins.audit.list": async (c, p) => pageOf(await c.host.listPluginAudit({ caller: who(c), limit: p.limit })),
  "plugins.safe_mode.set": (c, p) => c.host.setSafeModeFor({ caller: who(c), enabled: p["enabled"] }),
  "plugins.kill_all.set": (c, p) => c.host.setGlobalKillFor({ caller: who(c), enabled: p["enabled"] }),
  "plugins.catalogue.list": (c, p) => c.host.communityCatalogueList({ ...(p["query"] === undefined ? {} : { query: p["query"] }) }),
  "plugins.community_gate.get": (c) => c.host.communityGateGet(),
  "plugins.community_gate.set": (c, p) => c.host.communityGateSet({ caller: who(c), gate: p["gate"] }),
  "marketplace.community.inspect": (c, p) => c.host.communityInspect({ id: p["id"], ...(p["version"] === undefined ? {} : { version: p["version"] }) }),
  "marketplace.community.install": (c, p) => c.host.communityInstall({ id: p["id"], ...(p["version"] === undefined ? {} : { version: p["version"] }), ...(p["sha256"] === undefined ? {} : { sha256: p["sha256"] }), trusted: p["trusted"] }),
  "marketplace.community.update_check": (c, p) => c.host.communityUpdateCheck({ id: p["id"] }),
  "marketplace.community.update": (c, p) => c.host.communityUpdate({ id: p["id"], trusted: p["trusted"] }),
  "marketplace.community.add_url": (c, p) => c.host.communityAddUrl({ url: p["url"], ...(p["version"] === undefined ? {} : { version: p["version"] }), ...(p["sha256"] === undefined ? {} : { sha256: p["sha256"] }), trusted: p["trusted"] }),
  "marketplace.community.uninstall": (c, p) => c.host.communityUninstall({ id: p["id"] }),
  "ui.plugins.remove": (c, p) => c.host.removeUiPlugin({ id: p["id"] }, { id: who(c).id, source: "api" }),
  "ui.plugins.restore": (c, p) => c.host.restoreUiPlugin({ id: p["id"], version: p["version"] }, { id: who(c).id, source: "api" }),
  "ui.slots.list": (c) => c.host.listUiSlots(),
  "files.tree": (c, p) => c.host.filesTree({ caller: who(c), sessionId: p.sessionId, projectId: p.projectId, path: p.path }),
  "files.view": (c, p) => c.host.filesView({ caller: who(c), sessionId: p.sessionId, projectId: p.projectId, turnId: p.turnId, path: p.path, maxBytes: p.maxBytes }),
  "files.find": (c, p) => c.host.filesFind({ caller: who(c), sessionId: p.sessionId, projectId: p.projectId, query: p.query, kind: p.kind, limit: p.limit }),
  "sessions.turn_changes.list": (c, p) => c.host.turnChangesList({ caller: who(c), sessionId: p.sessionId, turnIds: p.turnIds }),
  "sessions.turn_changes.diff": (c, p) => c.host.turnChangesDiff({ caller: who(c), sessionId: p.sessionId, turnId: p.turnId, path: p.path }),
  "sessions.branch_changes.list": (c, p) => c.host.branchChangesList({ caller: who(c), sessionId: p.sessionId }),
  "sessions.branch_changes.diff": (c, p) => c.host.branchChangesDiff({ caller: who(c), sessionId: p.sessionId, path: p.path, repo: p.repo }),
  "sessions.branches.list": (c, p) => c.host.branchesList({ caller: who(c), sessionId: p.sessionId }),
  "sessions.branches.history": (c, p) => c.host.branchesHistory({ caller: who(c), sessionId: p.sessionId }),
  "sessions.branches.switch": (c, p) => c.host.branchesSwitch({ caller: who(c), sessionId: p.sessionId, repo: p.repo, branch: p.branch }),
  "projects.branches.list": (c, p) => c.host.projectBranchesList({ caller: who(c), projectId: p.projectId, ...(p.workspace === undefined ? {} : { workspace: p.workspace }) }),
  "projects.branches.history": (c, p) => c.host.projectBranchesHistory({ caller: who(c), projectId: p.projectId, ...(p.workspace === undefined ? {} : { workspace: p.workspace }) }),
  "projects.branches.switch": (c, p) => c.host.projectBranchesSwitch({ caller: who(c), projectId: p.projectId, ...(p.workspace === undefined ? {} : { workspace: p.workspace }), repo: p.repo, branch: p.branch }),
  "git.status": (c, p) => c.host.gitStatus({ caller: who(c), target: gitTarget(p.target), ...(p.repo === undefined ? {} : { repo: p.repo }) }),
  "git.diff": (c, p) => c.host.gitDiff({ caller: who(c), target: gitTarget(p.target), repo: p.repo, scope: p.scope, ...(p.path === undefined ? {} : { path: p.path }) }),
  "git.stage": (c, p) => c.host.gitStage({ caller: who(c), target: gitTarget(p.target), repo: p.repo, ...(p.paths === undefined ? {} : { paths: p.paths }) }),
  "git.unstage": (c, p) => c.host.gitUnstage({ caller: who(c), target: gitTarget(p.target), repo: p.repo, ...(p.paths === undefined ? {} : { paths: p.paths }) }),
  "git.discard": (c, p) => c.host.gitDiscard({ caller: who(c), target: gitTarget(p.target), repo: p.repo, paths: p.paths, ...(p.includeUntracked === undefined ? {} : { includeUntracked: p.includeUntracked }) }),
  "git.commit": (c, p) => c.host.gitCommit({ caller: who(c), target: gitTarget(p.target), repo: p.repo, message: p.message, ...(p.amend === undefined ? {} : { amend: p.amend }), ...(p.stageAll === undefined ? {} : { stageAll: p.stageAll }) }),
  "git.sync": (c, p) => c.host.gitSync({ caller: who(c), target: gitTarget(p.target), repo: p.repo, action: p.action, ...(p.setUpstream === undefined ? {} : { setUpstream: p.setUpstream }) }),
  "git.branches.create": (c, p) => c.host.gitCreateBranch({ caller: who(c), target: gitTarget(p.target), repo: p.repo, name: p.name, ...(p.base === undefined ? {} : { base: p.base }), ...(p.checkout === undefined ? {} : { checkout: p.checkout }) }),
  "git.commit_message": (c, p) => c.host.gitCommitMessage({ caller: who(c), target: gitTarget(p.target), repo: p.repo, ...(p.scope === undefined ? {} : { scope: p.scope }) }),
  "git.pr.current": (c, p) => c.host.gitPrCurrent({ caller: who(c), target: gitTarget(p.target), repo: p.repo }),
  "git.pr.checks": (c, p) => c.host.gitPrChecks({ caller: who(c), target: gitTarget(p.target), repo: p.repo, prNumber: p.prNumber }),
  "git.pr.detail": async (c, p) => {
    const { pr, checks, threads, stack } = await c.host.gitPrDetail({ caller: who(c), target: gitTarget(p.target), repo: p.repo, prNumber: p.prNumber });
    return { pr, checks, threads, stack };
  },
  "git.pr.watch": (c, p) => c.host.gitPrWatch({ caller: who(c), target: gitTarget(p.target), repo: p.repo, prNumber: p.prNumber, clientId: p.clientId }),
  "git.pr.unwatch": (c, p) => c.host.gitPrUnwatch({ caller: who(c), target: gitTarget(p.target), repo: p.repo, prNumber: p.prNumber, clientId: p.clientId }),
  "git.pr.comments": (c, p) => c.host.gitPrComments({ caller: who(c), target: gitTarget(p.target), repo: p.repo, prNumber: p.prNumber }),
  "git.pr.create": (c, p) => c.host.gitPrCreate({ caller: who(c), target: gitTarget(p.target), repo: p.repo, title: p.title, body: p.body, ...(p.base === undefined ? {} : { base: p.base }), ...(p.draft === undefined ? {} : { draft: p.draft }) }),
  "git.pr.update_branch": (c, p) => c.host.gitPrUpdateBranch({ caller: who(c), target: gitTarget(p.target), repo: p.repo, prNumber: p.prNumber }),
  "git.pr.merge": (c, p) => c.host.gitPrMerge({ caller: who(c), target: gitTarget(p.target), repo: p.repo, prNumber: p.prNumber, method: p.method, ...(p.deleteBranch === undefined ? {} : { deleteBranch: p.deleteBranch }) }),
  "git.pr.comment": (c, p) => c.host.gitPrComment({ caller: who(c), target: gitTarget(p.target), repo: p.repo, prNumber: p.prNumber, body: p.body, ...(p.replyToThreadId === undefined ? {} : { replyToThreadId: p.replyToThreadId }) }),
  "git.pr.resolve_thread": (c, p) => c.host.gitPrResolveThread({ caller: who(c), target: gitTarget(p.target), repo: p.repo, prNumber: p.prNumber, threadId: p.threadId, resolved: p.resolved }),
  "git.issues.list": (c, p) => c.host.gitIssuesList({ caller: who(c), target: gitTarget(p.target), repo: p.repo, source: p.source, text: p.query, state: p.state, assignee: p.assignee, labels: p.labels, author: p.author, sort: p.sort, cursor: p.cursor, limit: p.limit }),
  "git.issues.get": (c, p) => c.host.gitIssuesGet({ caller: who(c), target: gitTarget(p.target), repo: p.repo, source: p.source, ref: p.ref }),
  "git.issues.comments": (c, p) => c.host.gitIssuesComments({ caller: who(c), target: gitTarget(p.target), repo: p.repo, source: p.source, ref: p.ref, cursor: p.cursor }),
  "sessions.turn_changes.undo": (c, p) => c.host.turnChangesUndo({ caller: who(c), sessionId: p.sessionId, turnId: p.turnId, after: p.after }),
  "mcp.servers.list": (c) => pageOf(c.host.listMcpServers().items.map(mcpServerWire)),
  "mcp.servers.connect": (c, p) => c.host.connectMcpServer({ serverId: p.serverId, ...(p.url === undefined ? {} : { url: p.url }), ...(p.headers === undefined ? {} : { headers: p.headers }), trustAnnotations: p.trustAnnotations }).then(mcpServerWire),
  "mcp.servers.disconnect": (c, p) => c.host.disconnectMcpServer(p.serverId).then(mcpServerWire),
  "mcp.servers.set_loading": (c, p) => c.host.setMcpServerLoading(p.serverId, p.loading).then(mcpServerWire),
  "mcp.servers.remove": (c, p) => c.host.removeMcpServer(p.serverId),
  "mcp.session_servers.attach": async (c, p) => pageOf((await c.host.attachSessionMcpServers({ caller: who(c), sessionId: p.sessionId, servers: p.servers })).items.map(mcpServerWire)),
  "mcp.session_servers.detach": (c, p) => c.host.detachSessionMcpServers({ caller: who(c), sessionId: p.sessionId }),
  "workspace.folders.list": (c) => pageOf(c.host.listWorkspaceFolders().items),
  "workspace.folders.add": (c, p) => c.host.addWorkspaceFolder({ caller: who(c), path: p.path, access: p.access }),
  "workspace.folders.remove": (c, p) => c.host.removeWorkspaceFolder({ caller: who(c), path: p.path }),
  "session.folders.list": (c, p) => c.host.listSessionFolders({ caller: who(c), sessionId: p.sessionId }),
  "session.folders.add": (c, p) => c.host.addSessionFolder({ caller: who(c), sessionId: p.sessionId, path: p.path, access: p.access, scope: p.scope }),
  "session.folders.remove": (c, p) => c.host.removeSessionFolder({ caller: who(c), sessionId: p.sessionId, path: p.path, scope: p.scope }),
  "session.folders.set_access": (c, p) => c.host.setSessionFolderAccess({ caller: who(c), sessionId: p.sessionId, path: p.path, access: p.access, scope: p.scope }),
  "session.folders.set_project_folders": (c, p) => c.host.setSessionProjectFolders({ caller: who(c), sessionId: p.sessionId, enabled: p.enabled }),
  "prompts.list": (c) => pageOf(c.host.listPrompts().items),
  "prompts.get": (c, p) => c.host.getPrompt(p.id),
  "prompts.set": (c, p) => c.host.setPrompt({ id: p.id, text: p.text, ...(p.expectedRevision === undefined ? {} : { expectedRevision: p.expectedRevision }), ...(p.note === undefined ? {} : { note: p.note }), caller: who(c) }),
  "prompts.reset": (c, p) => c.host.resetPrompt(p.id, who(c)),
  "system_prompt.get": (c) => c.host.getSystemPrompt(),
  "system_prompt.set": (c, p) => c.host.setSystemPrompt({ ...(p.replacement === undefined ? {} : { replacement: p.replacement }), ...(p.addition === undefined ? {} : { addition: p.addition }), ...(p.expectedRevision === undefined ? {} : { expectedRevision: p.expectedRevision }) }),
  "system_prompt.reset": (c) => c.host.resetSystemPrompt(),
  "marketplace.list": (c) => c.host.marketplaceList(),
  "marketplace.inspect": (c, p) => c.host.marketplaceInspect({ kind: p.kind, ref: p.ref }),
  "marketplace.add": (c, p) => c.host.marketplaceAdd({ kind: p.kind, ref: p.ref, scope: p.scope, trusted: p.trusted }),
  "marketplace.update": (c, p) => c.host.marketplaceUpdate({ kind: p.kind, ref: p.ref, scope: p.scope, trusted: p.trusted }),
  "marketplace.remove": (c, p) => c.host.marketplaceRemove({ kind: p.kind, ref: p.ref, scope: p.scope }),
  "marketplace.upload": async (c, p) => c.host.marketplaceUpload({ name: p.name, data: await bodyBytes(c.body, ZIP_LIMITS.zipBytes) }),
  "marketplace.set_enabled": (c, p) => c.host.marketplaceSetEnabled({ ref: p.ref, enabled: p.enabled, scope: p.scope }),
  "turns.messages.list": async (c, p) => {
    const out = await c.host.listTurnMessages({ caller: who(c), sessionId: p.sessionId, turnId: p.turnId, beforeSequence: p.beforeSequence, limit: p.limit });
    const { turn: _turn, ...page } = transcriptTurnView(out, { lean: p.lean === true }) as ReturnType<typeof transcriptTurnView> & { readonly olderBeforeSequence: number | null };
    return page;
  },
  "turns.tool_results": async (c, p) => ({ items: await c.host.getToolResults({ caller: who(c), sessionId: p.sessionId, turnId: p.turnId, toolUseIds: p.toolUseIds }) }),
  "turns.get": async (c, p) => transcriptTurnView(await c.host.getTurn({ caller: who(c), sessionId: p.sessionId, turnId: p.turnId })),
  "turns.calls": async (c, p) => turnCallsView(await c.host.turnCalls({ caller: who(c), sessionId: p.sessionId, turnId: p.turnId })),
  "turns.list": async (c, p) => {
    const { timeline, items, nextAfterDepth } = await c.host.listTurns({ caller: who(c), sessionId: p.sessionId, timelineId: p.timelineId, afterDepth: afterDepthOf(p.cursor), limit: p.limit });
    return { timeline, items, nextCursor: nextAfterDepth == null ? null : String(nextAfterDepth) };
  },
  "turns.cancel": (c, p) => c.host.cancelTurn({ caller: who(c), sessionId: p.sessionId, turnId: p.turnId, reason: p.reason, clearQueue: p.clearQueue }),
  "turns.answer": (c, p) => c.host.answerTurn({ ...p, caller: who(c) } as never),
  "turns.feedback.get": (c, p) => c.host.getFeedback({ caller: who(c), sessionId: p.sessionId, turnId: p.turnId, messageId: p.messageId }),
  "turns.feedback.rate": (c, p) => c.host.rateFeedback({ ...feedbackOf(c, p), rating: p.rating, ...feedbackReviewOf(p) }, SessionFeedbackTrust.Verified),
  "turns.feedback.edit": (c, p) => c.host.editFeedback({ ...feedbackOf(c, p), rating: p.rating, ...feedbackReviewOf(p) }, SessionFeedbackTrust.Verified),
  "turns.feedback.remove": (c, p) => c.host.removeFeedback(feedbackOf(c, p), SessionFeedbackTrust.Verified),

  "approvals.list": async (c, p) => pageOf(await c.host.listPendingApprovals({ caller: who(c), sessionId: p.sessionId })),
  "approvals.answer": (c, p) => c.host.answerApproval({ ...p, caller: who(c) } as never),
  "approvals.waiting": (c, p) => c.host.listWaiting({ caller: who(c), cursor: p.cursor, limit: p.limit }),
  "approvals.inbox": (c, p) => c.host.listApprovalInbox({ caller: who(c), cursor: p.cursor, limit: p.limit }),
  "approvals.claim": async (c, p) => {
    const claimed = await c.host.claimApproval({ caller: who(c), approvalId: p.approvalId });
    return { approvalId: claimed.approvalId, claimedBy: claimed.claimedBy, expiresAt: claimed.claimExpiresAt };
  },
  "approvals.release": (c, p) => c.host.releaseApproval({ caller: who(c), approvalId: p.approvalId }),

  "files.attach": (c, p) =>
    c.host.attach({ caller: who(c), sessionId: p.sessionId, name: p.name, mediaType: c.contentType ?? "application/octet-stream", data: c.body ?? new Uint8Array() }),
  "files.list": async (c, p) => pageOf(await c.host.listFiles({ caller: who(c), sessionId: p.sessionId })),
  "files.get": (c, p) => c.host.getFile({ caller: who(c), fileId: p.fileId }),
  "files.read": readFileBytes,
  "files.delete": async (c, p) => {
    await c.host.deleteFile({ caller: who(c), fileId: p.fileId });
    return { deleted: true };
  },
  "files.units.read": async (c, p) => {
    const file = await c.host.getFile({ caller: who(c), fileId: p.fileId });
    const units = p.from === undefined && p.to === undefined ? undefined : { from: p.from, to: p.to };
    return fileUnitsView(
      await c.host.readHistory({ caller: who(c), sessionId: file.sessionId, scopes: ["file_units"], fileId: p.fileId, units, limit: p.limit, maxChars: p.maxChars, cursor: p.cursor }),
    );
  },

  "history.search": async (c, p) => ({
    ...(await c.host.searchHistory({ ...p, caller: who(c), since: dateOf(p.since), until: dateOf(p.until) } as never)),
    nextCursor: null,
  }),
  "history.read": (c, p) => c.host.readHistory({ ...p, caller: who(c) } as never),
  "memory.search": async (c, p) => memoryHitsView(await c.host.searchMemory({ ...p, caller: who(c), since: dateOf(p.since) } as never)),
  "memory.facts.add": (c, p) => c.host.addMemory({ caller: who(c), sessionId: p.sessionId, kind: p.kind, statement: p.statement, timelineId: p.timelineId }),
  "memory.facts.list": async (c, p) => pageOf((await c.host.listMemory({ ...p, caller: who(c) } as never)).items),
  "memory.facts.get": (c, p) => c.host.getMemory({ caller: who(c), memoryId: p.memoryId }),
  "memory.facts.edit": (c, p) => c.host.editMemory({ ...p, caller: who(c) } as never),
  "memory.facts.remove": (c, p) => c.host.removeMemory({ ...p, caller: who(c) } as never),
  "memory.facts.history": async (c, p) => clusterView(await c.host.readMemory({ caller: who(c), memoryId: p.memoryId })),
  "memory.facts.members": (c, p) => c.host.memoryMembers({ caller: who(c), memoryId: p.memoryId }),
  "memory.facts.import": async (c, p) =>
    importedView(await c.host.importMemories({ ...p, caller: who(c), items: (p.items as Params[]).map((entry) => ({ ...entry, createdAt: dateOf(entry.createdAt) })) } as never)),
  "memory.admin.tombstones.list": (c, p) => c.host.listTombstones({ ...p, caller: who(c) } as never),
  "memory.admin.tombstones.lift": (c, p) => c.host.liftTombstone({ caller: who(c), tombstoneId: p.tombstoneId }),
  "memory.admin.embeddings.status": (c, p) => c.host.memoryEmbeddingStatus({ caller: who(c), maxAttempts: p.maxAttempts }),
  "memory.admin.export": (c, p) => c.host.exportMemories({ ...p, caller: who(c) } as never),
  "memory.admin.tag": (c, p) => c.host.tagMemories({ caller: who(c), tags: p.tags }),
  "memory.labels.list": (c) => c.host.listMemoryLabels({ caller: who(c) }),
  "memory.labels.create": (c, p) => c.host.createMemoryLabel({ ...p, caller: who(c) } as never),
  "memory.labels.update": (c, p) => c.host.updateMemoryLabel({ ...p, caller: who(c) } as never),
  "memory.labels.delete": (c, p) => c.host.deleteMemoryLabel({ ...p, caller: who(c) } as never),

  "models.list": async (c, p) => pageOf(await c.host.models({ providerId: p.providerId })),
  "models.get": (c, p) => c.host.model({ address: p.address }),
  "usage.report": (c, p) => c.host.usageReport({ ...p, caller: who(c), startedFrom: dateOf(p.startedFrom), startedTo: dateOf(p.startedTo) } as never),
  "usage.accounts": (c, p) => c.host.accountUsage({ refresh: p.refresh }),
  "usage.active": async (c, p) => activeView(await c.host.countActiveTurns({ ...p, caller: who(c), startedFrom: dateOf(p.startedFrom), startedTo: dateOf(p.startedTo) } as never)),

  "config.describe": (c) => descriptionView(c.host.describe(), scopeAllows(c.caller.scopes, Scope.ConfigAdmin)),
  "config.explain": (c, p) => c.host.explain(p.key, { sessionType: p.sessionType, call: p.call, ...(p.sessionId === undefined ? {} : { sessionId: p.sessionId, caller: who(c) }) }),
  "config.doctor": async (c) => doctorView(await c.host.doctor()),
  "config.storage_inventory": (c) => c.host.getStorageInventory({ caller: who(c), signal: c.signal }),
  "embedding.get": (c) => c.host.embeddingState(),
  "embedding.set": (c, p) => c.host.setEmbedding({ model: p.model, ...(p.dimensions === undefined ? {} : { dimensions: p.dimensions }), confirm: p.confirm }),
  "config.keys": (c) => c.host.settingKeys(),
  "session_types.list": (c, p) => c.host.listSessionTypes({ caller: who(c), activeOnly: p.activeOnly }),
  "session_types.get": (c, p) => c.host.getSessionType({ caller: who(c), code: p.code }),
  "session_types.settings.get": (c, p) => c.host.getSessionTypeSettings({ caller: who(c), code: p.code, version: p.version }),
  "session_types.settings.versions": (c, p) => c.host.listSessionTypeSettingsVersions({ caller: who(c), code: p.code }),
  "session_types.settings.update": (c, p) => c.host.updateSessionTypeSettings({ ...p, caller: who(c) } as never),
  "session_types.settings.restore": (c, p) => c.host.restoreSessionTypeSettings({ caller: who(c), code: p.code, version: p.version, expectedVersion: p.expectedVersion }),
  "session_types.settings.diff": (c, p) => c.host.diffSessionTypeSettings({ caller: who(c), code: p.code, from: p.from, to: p.to }),

  "traces.turn.get": async (c, p) => traceSpansView(await c.host.getTurnTrace({ caller: who(c), sessionId: p.sessionId, turnId: p.turnId })),
  "traces.turn.read": async (c, p) =>
    await primedLines(c.host.streamTurnTrace({ caller: who(c), sessionId: p.sessionId, turnId: p.turnId, attempt: p.attempt, includeDeltas: p.includeDeltas, detail: "summary" })),
  "traces.session.build": async (c, p) => sessionTraceView(await c.host.buildSessionTrace({ caller: who(c), sessionId: p.sessionId })),

  "labels.list": (c, p) => c.host.listLabels({ caller: labelCaller(c), projectId: p.projectId }),
  "labels.create": (c, p) => c.host.createLabel({ ...p, caller: labelCaller(c) } as never),
  "labels.update": (c, p) => c.host.updateLabel({ ...p, caller: labelCaller(c) } as never),
  "labels.categories.create": (c, p) => c.host.createLabelCategory({ ...p, caller: labelCaller(c) } as never),
  "labels.categories.rename": (c, p) => c.host.renameLabelCategory({ ...p, caller: labelCaller(c) } as never),
  "labels.categories.delete": (c, p) => c.host.deleteLabelCategory({ ...p, caller: labelCaller(c) } as never),
  "labels.delete": (c, p) => c.host.deleteLabel({ caller: labelCaller(c), projectId: p.projectId, labelId: p.labelId }),
  "labels.assignments.list": (c, p) => c.host.listLabelAssignments({ caller: labelCaller(c), projectId: p.projectId, targetKind: p.targetKind }),
  "labels.assignments.set": (c, p) => c.host.setLabelAssignments({ caller: labelCaller(c), projectId: p.projectId, targetKind: p.targetKind, targetId: p.targetId, labelIds: p.labelIds }),
  "issues.create": async (c, p) =>
    issueView(
      await c.host.createIssue({ caller: who(c), title: p.title, body: p.body, projectId: p.projectId, sessionId: p.sessionId, parentId: p.parentId, milestoneId: p.milestoneId, assignee: p.assignee, labels: p.labels, position: p.position, externalRef: p.externalRef }),
    ),
  "issues.get": async (c, p) => issueView(await c.host.getIssue({ caller: who(c), issueId: p.issueId })),
  "issues.list": async (c, p) => {
    const offset = offsetOf(p.cursor);
    const rows = await c.host.listIssues({ caller: who(c), projectId: p.projectId, sessionId: p.sessionId, state: p.state, assignee: assigneeFilterOf(p.assignee), label: p.label, number: p.number, milestoneId: p.milestoneId, limit: p.limit, offset });
    return issuePage(rows.map(issueView), p.limit, offset);
  },
  "issues.update": async (c, p) =>
    issueView(
      await c.host.updateIssue({ caller: who(c), issueId: p.issueId, state: p.state, closeReason: p.closeReason, assignee: p.assignee, labels: p.labels, title: p.title, body: p.body, milestoneId: p.milestoneId, position: p.position, expectedUpdatedAt: dateOf(p.expectedUpdatedAt) }),
    ),
  "issues.comment": (c, p) => c.host.commentIssue({ caller: who(c), issueId: p.issueId, text: p.text }),
  "issues.events": async (c, p) => pageOf(await c.host.listIssueEvents({ caller: who(c), issueId: p.issueId })),

  "milestones.create": (c, p) => c.host.createMilestone({ caller: who(c), projectId: p.projectId, title: p.title }),
  "milestones.list": async (c, p) => ({ items: await c.host.listMilestones({ caller: who(c), projectId: p.projectId }) }),
  "milestones.update": (c, p) => c.host.updateMilestone({ caller: who(c), projectId: p.projectId, milestoneId: p.milestoneId, title: p.title, state: p.state, expectedUpdatedAt: new Date(p.expectedUpdatedAt) }),

  "plugin_data.openapi": (c) => {
    const caller = who(c);
    const served = c.host.pluginDataCollections({ caller }).map((one) => c.host.pluginDataSchema({ caller, plugin: one.plugin, collection: one.name }));
    return pluginDataOpenApi(toOpenApi(), served.map((one) => ({ plugin: one.plugin, name: one.name, scopes: one.scopes, api: one.apiLevel, schema: one.schema, schema_version: one.schemaVersion })));
  },
  "plugin_data.collections": (c, p) => pageOf(c.host.pluginDataCollections({ caller: who(c), plugin: p.plugin })),
  "plugin_data.schema": (c, p) => c.host.pluginDataSchema({ caller: who(c), plugin: p.plugin, collection: p.collection }),
  "plugin_data.list": async (c, p) =>
    recordPage(await c.host.pluginDataList({ caller: who(c), plugin: p.plugin, collection: p.collection, scopeKind: p.scopeKind, scopeId: p.scopeId, filter: jsonParam("filter", p.filter), order: jsonParam("order", p.order), limit: p.limit, after: p.after })),
  "plugin_data.query": async (c, p) =>
    recordPage(await c.host.pluginDataList({ caller: who(c), plugin: p.plugin, collection: p.collection, scopeKind: p.scopeKind, scopeId: p.scopeId, filter: p.filter, order: p.order, limit: p.limit, after: p.after })),
  "plugin_data.get": async (c, p) => recordView(await c.host.pluginDataGet({ caller: who(c), plugin: p.plugin, collection: p.collection, id: p.id, scopeKind: p.scopeKind, scopeId: p.scopeId })),
  "plugin_data.create": async (c, p) => recordView(await c.host.pluginDataCreate({ caller: who(c), plugin: p.plugin, collection: p.collection, data: p.data, id: p.id, scopeKind: p.scopeKind, scopeId: p.scopeId })),
  "plugin_data.update": async (c, p) =>
    recordView(await c.host.pluginDataUpdate({ caller: who(c), plugin: p.plugin, collection: p.collection, id: p.id, data: p.data, version: p.version, merge: p.merge, scopeKind: p.scopeKind, scopeId: p.scopeId })),
  "plugin_data.delete": async (c, p) => ({ deleted: await c.host.pluginDataDelete({ caller: who(c), plugin: p.plugin, collection: p.collection, id: p.id, scopeKind: p.scopeKind, scopeId: p.scopeId }) }),
  "plugin_data.files.put": async (c, p) =>
    fileMetaView(await c.host.pluginDataFilePut({ caller: who(c), plugin: p.plugin, collection: p.collection, id: p.id, field: p.field, name: p.name, mediaType: c.contentType ?? "application/octet-stream", data: c.body ?? new Uint8Array(), scopeKind: p.scopeKind, scopeId: p.scopeId })),
  "plugin_data.files.get": readPluginFile,
  "plugin_data.files.delete": async (c, p) => ({ deleted: await c.host.pluginDataFileDelete({ caller: who(c), plugin: p.plugin, collection: p.collection, id: p.id, field: p.field, scopeKind: p.scopeKind, scopeId: p.scopeId }) }),
  "plugin_data.vector_search": async (c, p) =>
    hitPage(await c.host.pluginDataVectorSearch({ caller: who(c), plugin: p.plugin, collection: p.collection, mode: p.mode, text: p.text, vector: p.vector, limit: p.limit, scopeKind: p.scopeKind, scopeId: p.scopeId })),
  "plugin_data.reactions.create": (c, p) => c.host.createPluginReaction(reactionInput(p), { caller: who(c) }),
  "plugin_data.reactions.list": (c, p) => c.host.listPluginReactions({ plugin: p.plugin, collection: p.collection, enabled: p.enabled }),
  "plugin_data.reactions.get": async (c, p) => reactionOf(await c.host.getPluginReaction({ id: p.id }), p),
  "plugin_data.reactions.delete": async (c, p) => {
    reactionOf(await c.host.getPluginReaction({ id: p.id }), p);
    return c.host.deletePluginReaction({ id: p.id });
  },
  "plugin_data.batch": async (c, p) => batchView(await c.host.pluginDataBatch({ caller: who(c), plugin: p.plugin, collection: p.collection, ops: p.ops })),

  "projects.create": async (c, p) => projectView(await c.host.createProject({ caller: who(c), name: p.name, repos: p.repos })),
  "projects.add": async (c, p) => projectView(await c.host.addProject({ caller: who(c), path: p.path })),
  "projects.get": async (c, p) => projectView(await c.host.getProject({ caller: who(c), projectId: p.projectId })),
  "projects.context.get": (c, p) => c.host.getProjectContext({ caller: who(c), projectId: p.projectId, kind: p.kind, name: p.name }),
  "projects.orchestrator.ensure": (c, p) => c.host.ensureProjectOrchestrator({ caller: who(c), projectId: p.projectId }),
  "projects.list": async (c) => pageOf(await c.host.listProjects({ caller: who(c) })),
  "projects.summaries": async (c) => pageOf(await c.host.listProjectSummaries({ caller: who(c) })),
  "projects.folders.shared": async (c, p) => pageOf(await c.host.listSharedFolders({ caller: who(c), excludeProjectId: p.excludeProjectId })),
  "projects.update": async (c, p) =>
    projectView(await c.host.updateProject({ caller: who(c), projectId: p.projectId, name: p.name, kind: p.kind, tracker: p.tracker, expectedUpdatedAt: dateOf(p.expectedUpdatedAt) })),
  "projects.remove": (c, p) => c.host.removeProject({ caller: who(c), projectId: p.projectId }),
  "projects.repos.list": async (c, p) => pageOf(await c.host.listProjectRepos({ caller: who(c), projectId: p.projectId })),
  "projects.repos.inspect": (c, p) => c.host.inspectProjectRepo({ caller: who(c), projectId: p.projectId, path: p.path }),
  "projects.repos.add": (c, p) => c.host.addProjectRepo({ caller: who(c), projectId: p.projectId, path: p.path, url: p.url, name: p.name }),
  "projects.repos.remove": (c, p) => c.host.removeProjectRepo({ caller: who(c), projectId: p.projectId, repoId: p.repoId, force: p.force }),
  "projects.repos.redetect": (c, p) => c.host.redetectProjectRepo({ caller: who(c), projectId: p.projectId, repoId: p.repoId }),
  "projects.people.list": async (c, p) => pageOf(await c.host.listProjectPeople({ caller: who(c), projectId: p.projectId })),
  "projects.people.add": (c, p) => c.host.addProjectPerson({ caller: who(c), projectId: p.projectId, person: p.person, role: p.role }),
  "projects.people.remove": (c, p) => c.host.removeProjectPerson({ caller: who(c), projectId: p.projectId, person: p.person }),
  "projects.workspaces.create": (c, p) =>
    c.host.createProjectWorkspace({ caller: who(c), projectId: p.projectId, name: p.name, repos: p.repos, branch: p.branch, base: p.base, includeFolders: p.includeFolders, parent: p.parent, origin: p.origin, setup: p.setup, sharedDirectories: p.sharedDirectories }),
  "projects.workspaces.list": async (c, p) => {
    const input = { caller: who(c), projectId: p.projectId };
    const [items, listed] = await Promise.all([c.host.listProjectWorkspaces(input), c.host.listProjectExternalWorktrees(input)]);
    return { ...pageOf(items), ...listed };
  },
  "projects.workspaces.setup_approve": (c, p) => c.host.approveProjectWorkspaceSetup({ caller: who(c), projectId: p.projectId, repo: p.repo, command: p.command }),
  "projects.workspaces.recreate": (c, p) => c.host.recreateProjectWorkspace({ caller: who(c), projectId: p.projectId, name: p.name }),
  "projects.workspaces.lineage": async (c, p) => pageOf((await c.host.listWorkspaceLineage({ caller: who(c), projectId: p.projectId })).map(lineageView)),
  "projects.workspaces.status": async (c, p) => pageOf(await c.host.projectWorkspaceStatus({ caller: who(c), projectId: p.projectId, name: p.name, refresh: p.refresh })),
  "projects.workspaces.remove": (c, p) => c.host.removeProjectWorkspace({ caller: who(c), projectId: p.projectId, name: p.name, force: p.force }),
  "jobs.list": async (c, p) => pageOf(await c.host.listJobs({ caller: who(c), sessionId: p.sessionId, states: p.states, limit: p.limit })),
  "jobs.get": (c, p) => c.host.getJob({ caller: who(c), jobId: p.jobId }),
  "jobs.cancel": (c, p) => c.host.cancelJob({ caller: who(c), jobId: p.jobId }),
  "timers.create": (c, p) => c.host.createTimer({ caller: who(c), sessionId: p.sessionId, name: p.name, schedule: p.schedule, template: p.template, tools: p.tools, access: p.access }),
  "timers.list": async (c, p) => ({ items: await c.host.listTimers({ caller: who(c), sessionId: p.sessionId, ...(p.state === undefined ? {} : { state: p.state }) }) }),
  "timers.get": (c, p) => c.host.getTimer({ caller: who(c), timerId: p.timerId }),
  "timers.pause": (c, p) => c.host.pauseTimer({ caller: who(c), timerId: p.timerId }),
  "timers.resume": (c, p) => c.host.resumeTimer({ caller: who(c), timerId: p.timerId }),
  "timers.cancel": (c, p) => c.host.cancelTimer({ caller: who(c), timerId: p.timerId }),

  "events.read": (c, p) => (requireEventScopes(c, p.types), c.host.readEvents({ caller: who(c), types: p.types, after: p.after, limit: p.limit }).then((page) => ({ events: page.events, floor: page.floor, head: page.head }))),

  "notifications.list": (c, p) => c.host.listNotifications({ caller: who(c), includeSeen: p.includeSeen, limit: p.limit }),
  "notifications.mark_seen": async (c, p) => {
    if ((p.ids === undefined) === (p.all !== true)) {
      throw new ApiError(WireErrorCode.InvalidParams, "name the ids to mark, or all: true (not both, not neither)");
    }
    return { marked: await c.host.markNotificationsSeen({ caller: who(c), ids: p.all === true ? null : p.ids }) };
  },
  "notifications.dismiss": async (c, p) => ({ dismissed: await c.host.dismissNotifications({ caller: who(c), ids: p.ids }) }),
  "notifications.answer_self_edit": async (c, p) => {
    await c.host.answerSelfEditApproval({ caller: who(c), approvalId: p.approvalId, decision: p.decision });
    return { ok: true };
  },
  "notifications.settings.get": async (c) => ({ preferences: await c.host.getNotificationSettings(who(c)) }),
  "notifications.settings.set": async (c, p) => ({ preferences: await c.host.setNotificationSettings(who(c), p.preferences) }),
  "notifications.hook_scripts.get": (c) => {
    if (!c.host.isOperator(who(c))) throw new ApiError(WireErrorCode.ForbiddenScope, "Session hook scripts require a host operator");
    return c.host.sessionHookActions.view();
  },
  "notifications.hook_scripts.set": (c, p) => {
    if (!c.host.isOperator(who(c))) throw new ApiError(WireErrorCode.ForbiddenScope, "Session hook scripts require a host operator");
    const saved = c.host.sessionHookActions.set(p.kind, p.script);
    if (saved === null) throw new ApiError(WireErrorCode.InvalidParams, "This host must enable hook scripts and the executable must be an absolute path on the host");
    return saved;
  },
  "client.log": (c, p) => ({ logged: c.host.logClientEvents({ caller: who(c), events: p.events }) }),
  "presence.set": async (c, p) => {
    try {
      c.host.setPresence({ caller: who(c), clientId: p.clientId, visible: p.visible, focusedSessionId: p.focusedSessionId ?? null, typing: p.typing ?? false });
    } catch (error) {
      if (error instanceof PresenceClientBound) {
        throw new ApiError(AiErrorCode.PresenceClientBound as WireErrorCode, error.message);
      }
      throw error;
    }
    return { ok: true };
  },
  "webhooks.create": (c, p) => c.host.createWebhook({ url: p.url, eventTypes: p.eventTypes, enabled: p.enabled }),
  "webhooks.list": (c) => c.host.listWebhooks(),
  "webhooks.update": (c, p) => c.host.updateWebhook({ id: p.id, url: p.url, eventTypes: p.eventTypes, enabled: p.enabled }),
  "webhooks.delete": (c, p) => c.host.deleteWebhook({ id: p.id }),
  "webhooks.test": (c, p) => c.host.testWebhook({ id: p.id }),
  "webhooks.inbound_create": (c, p) => c.host.createInboundHook({ name: p.name, enabled: p.enabled }),
  "webhooks.inbound_list": (c) => c.host.listInboundHooks(),
  "webhooks.inbound_delete": (c, p) => c.host.deleteInboundHook({ name: p.name }),
  "webhooks.deliveries": (c, p) => c.host.webhookDeliveries({ id: p.id, after: p.after, limit: p.limit }),

  "admin.files.collect": async (c, p) => {
    const report = await c.host.adminCollectFiles({ caller: who(c), limit: p.limit });
    return { ...report, failed: report.failed.length };
  },
  "admin.drain": (c) => c.host.adminDrain({ caller: who(c) }),
  "terminals.create": (c, p) => c.host.createTerminal({ caller: who(c), cwd: p.cwd, sessionId: p.sessionId, projectId: p.projectId, shell: p.shell, cols: p.cols, rows: p.rows, title: p.title, idempotencyKey: p.idempotencyKey }),
  "terminals.list": (c, p) => ({ items: c.host.listTerminals({ caller: who(c), sessionId: p.sessionId, projectId: p.projectId, status: p.status }) }),
  "terminals.get": (c, p) => c.host.getTerminal({ caller: who(c), id: p.id }),
  "terminals.update": (c, p) => c.host.updateTerminal({ caller: who(c), id: p.id, shared: p.shared, title: p.title }),
  "terminals.close": (c, p) => c.host.closeTerminal({ caller: who(c), id: p.id }),
  "terminals.resize": (c, p) => c.host.resizeTerminal({ caller: who(c), id: p.id, cols: p.cols, rows: p.rows, intent: p.intent }),
  "terminals.input": (c, p) => c.host.terminalInput({ caller: who(c), id: p.id, dataB64: p.dataB64 }),
  "terminals.ack": (c, p) => c.host.ackTerminal({ caller: who(c), id: p.id, chars: p.chars }),
  "terminals.shells": async (c) => ({ items: (await c.host.terminalShells({ caller: who(c) })).map(shellView) }),
  "speech.status": (c, p) => c.host.speechStatus({ caller: who(c), model: p.model }),
  "harnesses.status": (c, p) => c.host.harnessesStatus({ caller: who(c), refresh: p.refresh, harnessId: p.harnessId }),
  "harnesses.sign_in": (c, p) => c.host.harnessesSignIn({ caller: who(c), harnessId: p.harnessId }),
  "harnesses.install": (c, p) => c.host.harnessesInstall({ caller: who(c), harnessId: p.harnessId }),
  "harnesses.models": (c, p) => c.host.harnessesModels({ caller: who(c), refresh: p.refresh, harnessId: p.harnessId }),
  "speech.download": (c, p) => c.host.speechDownload({ caller: who(c), consent: p.consent, modelId: p.modelId }),
  "speech.download_cancel": (c, p) => c.host.speechDownloadCancel({ caller: who(c), modelId: p.modelId }),
  "speech.model_remove": (c, p) => c.host.speechModelRemove({ caller: who(c), modelId: p.modelId }),
  "speech.start": (c, p) =>
    c.host.speechStart({
      caller: who(c),
      language: p.language,
      run: p.run,
      model: p.model,
      removeFillers: p.removeFillers,
      vocabulary: p.vocabulary as { term: string; heardAs?: string }[] | undefined,
      vad: p.vad,
      early: p.early,
      useGpu: p.useGpu,
      keepLoadedS: p.keepLoadedS,
    }),
  "speech.audio": (c, p) => c.host.speechAudio({ caller: who(c), sessionId: p.sessionId, run: p.run, seq: p.seq, pcmB64: p.pcmB64 }),
  "speech.stop": (c, p) => c.host.speechStop({ caller: who(c), sessionId: p.sessionId, run: p.run, cancel: p.cancel }),
  "speech.consent": (c, p) => c.host.speechConsent({ caller: who(c), model: p.model, granted: p.granted }),
  "host.drain": async (c, p) => {
    const result = await c.host.hostDrain({ caller: who(c), timeoutSeconds: p.timeoutSeconds, cancelAfterTimeout: p.cancelAfterTimeout, restart: p.restart, pendingSwap: p.pendingSwap });
    return { ...result, subagentsCancelled: result.subagentsCancelled ?? result.delegatesCancelled };
  },
};

export const HOST_STREAMS: Readonly<Record<string, StreamBinding>> = {
  "turns.follow": followFeed,
  "sessions.watch": watchSessions,
  "approvals.watch": watchApprovals,
  "jobs.watch": watchJobs,
  "ui.watch": watchUi,
  "memory.watch": watchMemory,
  "events.subscribe": subscribeEvents,
  "host.events": (c) => hostEvents(c.host, c.signal),
  "presence.watch": watchPresence,
  "terminals.attach": attachTerminal,
  "terminals.watch": watchTerminals,
  "speech.follow": followSpeech,
  "plugin_data.subscribe": subscribePluginData,
};

export const HEAD_STREAMS: ReadonlySet<string> = new Set(["events.subscribe"]);
