import { newId, withTimeout } from "@agent-harness/core";
import { HostLogKind, HostLogLevel, HostLogThresholdMs, hostLog } from "@agent-harness/core/HostLog";
import type { AiCaller } from "@agent-harness/core";
import { META_PATH, SHUTDOWN_PATH, Scope, WS_PATH, WireErrorCode } from "@agent-harness/protocol";
import type { IHost } from "@agent-harness/host";

import { admitHostTenant, authenticate, bearerToken, scopeAllows } from "./Auth";
import { createDispatcher } from "./Dispatcher";
import { registerSettingsTools } from "./SettingsTools";
import type { Dispatcher, DispatcherOptions } from "./Dispatcher";
import { ApiError } from "./Errors";
import { handleHook, isHookPath } from "./Hooks";
import { originAllowed } from "./Origin";
import { errorResponse, handleRest, jsonResponse, isCataloguePath } from "./Rest";
import { handleDocumentation } from "./Documentation";
import { handleV1, isV1Path } from "./v1/Router";
import { isWebBundlePath, serveWebBundle } from "./WebBundle";
import type { V1Options } from "./v1/Router";
import type { RequestLog, RestOptions } from "./Rest";
import { handleSse, isSsePath } from "./SseStream";
import { RequestTracker } from "./Requests";
import { createStreamTickets } from "./StreamTickets";
import { DEFAULT_WS_OPTIONS, createWebSocketHandlers, wsUpgradeHeaders } from "./Ws";
import type { WsData, WsOptions } from "./Ws";
import type { DeploymentAdmission, DeploymentContinuity } from "./DeploymentAdmission";
import { BrowserControllerPrivatePath } from "@agent-harness/protocol/BrowserAutomation";

export { SHUTDOWN_PATH };

export type ApiServerOptions = {
  readonly host: IHost;
  readonly hostname?: string;
  readonly port?: number;
  readonly ownHost?: boolean;
  readonly limits?: { readonly jsonBytes?: number; readonly uploadBytes?: number };
  readonly corsOrigins?: readonly string[];
  readonly v1?: V1Options;
  readonly webBundleDir?: string;
  readonly ws?: Partial<WsOptions>;
  readonly dispatcher?: Omit<DispatcherOptions, "closing">;
  readonly drainSeconds?: number;
  readonly log?: (entry: RequestLog) => void;
  readonly requests?: RequestTracker;
  readonly onStopped?: () => void;
  readonly deploymentAdmission?: DeploymentAdmission;
  readonly browserController?: { handle(request: Request): Promise<Response | null>;closeInputs(operationId?:string):Promise<void>;prepareStop():Promise<void> };
  readonly selfEditDiscovery?: { handle(request: Request): Promise<Response | null>; revoke(): void };
};

export interface ApiServer {
  readonly url: string;
  readonly hostname: string;
  readonly port: number;
  readonly dispatch: Dispatcher;
  stop(): Promise<void>;
  readonly closed: Promise<void>;
  releaseDeployment(receiptId: string): Promise<void>;
  freezeDeployment(timeoutMs: number,cleanupOperationId?:string): Promise<void>;
  probeDeployment(receiptId: string, input: DeploymentContinuity & { caller: AiCaller }): Promise<DeploymentContinuity>;
  acknowledgeDeployment(receiptId: string, proof: DeploymentContinuity): DeploymentContinuity;
  acknowledgeBootstrapDeployment(receiptId: string, generation: number): void;
}

const DEFAULT_JSON_BYTES = 1024 * 1024;
const DEFAULT_UPLOAD_BYTES = 64 * 1024 * 1024;

export async function startApiServer(options: ApiServerOptions): Promise<ApiServer> {
  const { host } = options;
  const ownHost = options.ownHost ?? true;
  let closingNow = false;
  const closing = (): boolean => closingNow;
  const admission = options.deploymentAdmission;
  if (admission && admission.phase !== "open" && !ownHost) throw new Error("deployment_host_ownership_required");
  const dispatch = createDispatcher(host, { ...options.dispatcher, closing, ...(admission ? { admission: (method) => admission.permits(method) } : {}) });
  const rest: RestOptions = {
    jsonBytes: options.limits?.jsonBytes ?? DEFAULT_JSON_BYTES,
    uploadBytes: options.limits?.uploadBytes ?? DEFAULT_UPLOAD_BYTES,
    corsOrigins: options.corsOrigins ?? [],
    log: (entry) => {
      if (entry.ms >= HostLogThresholdMs.SlowRequest) {
        hostLog(HostLogLevel.Warn, HostLogKind.SlowRequest, { op: entry.method ?? "unmatched", status: entry.status, ms: entry.ms, requestId: entry.requestId });
      }
      options.log?.(entry);
    },
  };
  const tickets = createStreamTickets();
  const requests = options.requests ?? new RequestTracker();
  const sockets = createWebSocketHandlers({ host, dispatch, options: { ...DEFAULT_WS_OPTIONS, ...options.ws }, closing, requests });
  const removeSettingsTools = await registerSettingsTools(host, dispatch);
  let stopping: Promise<void> | null = null;
  let finished!: () => void;
  const closed = new Promise<void>((resolve) => (finished = resolve));

  if (ownHost && (admission === undefined || admission.phase === "open")) {
    await host.start();
  }

  const peer = (request: Request): string | null => server.requestIP(request)?.address ?? null;

  async function shutdown(request: Request): Promise<Response> {
    const requestId = request.headers.get("x-request-id") ?? newId();
    try {
      const caller = await authenticate(host, bearerToken(request.headers.get("authorization")), peer(request));
      admitHostTenant(host, caller);
      if (!scopeAllows(caller.scopes, Scope.AdminOperator)) {
        throw new ApiError(WireErrorCode.ForbiddenScope, `this token lacks the scope ${Scope.AdminOperator}`, { required: Scope.AdminOperator });
      }
      setTimeout(() => void stop(), 10);
      return jsonResponse({ stopping: true }, 202, requestId);
    } catch (error) {
      return errorResponse(error, requestId);
    }
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const path = new URL(request.url).pathname;
    const cleanup=path===BrowserControllerPrivatePath.Release||path===BrowserControllerPrivatePath.PageRelease;
    const readPreflight=request.method==="OPTIONS"&&request.headers.get("access-control-request-method")==="GET"&&isCataloguePath(path);
    if (admission && !admission.permits("") && !cleanup && !readPreflight && path !== WS_PATH && !(request.method === "GET" && isCataloguePath(path)) && path !== META_PATH && path !== SHUTDOWN_PATH) {
      return errorResponse(new ApiError(WireErrorCode.ShuttingDown, "deployment admission is closed"), newId());
    }
    const documentation = handleDocumentation(request, rest);
    if (documentation !== null) return documentation;
    const privateBrowser = await options.browserController?.handle(request);
    if (privateBrowser) return privateBrowser;
    const privateDiscovery = await options.selfEditDiscovery?.handle(request);
    if (privateDiscovery) return privateDiscovery;
    if (path === WS_PATH) {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return errorResponse(new ApiError(WireErrorCode.MethodNotAllowed, `${WS_PATH} is a WebSocket: upgrade the connection`), newId());
      }
      const origin = request.headers.get("origin");
      if (!originAllowed(origin, request.headers.get("host"), rest.corsOrigins)) {
        return errorResponse(new ApiError(WireErrorCode.ForbiddenScope, "the WebSocket is refused for this Origin", { origin }), newId());
      }
      return server.upgrade(request, { data: sockets.newData(), headers: wsUpgradeHeaders(request) }) ? undefined : errorResponse(new ApiError(WireErrorCode.InvalidParams, "the WebSocket upgrade failed"), newId());
    }
    if (path === SHUTDOWN_PATH && request.method === "POST") {
      return await shutdown(request);
    }
    if (isHookPath(path)) {
      return await handleHook(request, host, closing);
    }
    if (isSsePath(path)) {
      return (await handleSse(request, { host, dispatch, options: rest, closing, peer, tickets })) ?? errorResponse(new ApiError(WireErrorCode.MethodNotFound, `no route ${request.method} ${path}`), newId());
    }
    if (isCataloguePath(path)) {
      return await handleRest(request, { host, dispatch, options: rest, closing, peer });
    }
    if (isV1Path(path)) {
      return await handleV1(request, { host, options: rest, closing, peer, ...(options.v1 === undefined ? {} : { v1: options.v1 }) });
    }
    if (isWebBundlePath(path)) {
      return closing() ? errorResponse(new ApiError(WireErrorCode.ShuttingDown, "the server is shutting down"), newId()) : serveWebBundle(request, options.webBundleDir);
    }
    return errorResponse(new ApiError(WireErrorCode.MethodNotFound, `no route ${request.method} ${path}`), newId());
  }

  let server: ReturnType<typeof Bun.serve<WsData>>;
  try {
    server = Bun.serve<WsData>({
      hostname: options.hostname ?? "127.0.0.1",
      port: options.port ?? 0,
      maxRequestBodySize: Math.max(rest.uploadBytes, rest.jsonBytes) + 1024 * 1024,
      idleTimeout: 60,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        const logSlow = path !== WS_PATH && !isCataloguePath(path) && !isSsePath(path);
        const end = requests.begin(`${request.method} ${path}`, logSlow);
        try {
          return await handle(request);
        } finally {
          end();
        }
      },
      websocket: sockets.websocket,
    });
  } catch (error) {
    if (ownHost) {
      await host.dispose().catch(() => undefined);
    }
    throw error;
  }

  function stop(): Promise<void> {
    stopping ??= (async () => {
      closingNow = true;
      admission?.freeze();
      options.selfEditDiscovery?.revoke();
      await options.browserController?.prepareStop();
      await options.browserController?.closeInputs();
      sockets.goodbye();
      removeSettingsTools();
      const drain = Date.now() + (options.drainSeconds ?? 10) * 1000;
      while (requests.count > 0 && Date.now() < drain) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      if (ownHost) await host.dispose();
      const stopped = server.stop();
      await server.stop(true);
      await stopped.catch(() => undefined);
      options.onStopped?.();finished();
    })().catch(error=>{stopping=null;throw error;});
    return stopping;
  }

  const hostname = server.hostname ?? "127.0.0.1";
  const port = server.port ?? 0;
  return { url: `http://${hostname}:${port}`, hostname, port, dispatch, stop, closed,
    releaseDeployment: async (receiptId) => {
      if (!admission || closingNow) throw new Error("deployment_release_unavailable");
      await admission.release(receiptId, async () => { if (ownHost) await host.start(); if (closingNow) throw new Error("deployment_server_closed"); });
    },
    freezeDeployment: async (timeoutMs,cleanupOperationId) => {
      if (!admission || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw new Error("deployment_freeze_unavailable");
      admission.freeze();
      options.selfEditDiscovery?.revoke();
      await options.browserController?.closeInputs(cleanupOperationId);
      const deadline = Date.now() + timeoutMs;
      while (requests.count > 0) {
        if (Date.now() >= deadline) throw new Error("STALE: deployment_request_barrier");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    probeDeployment: async (receiptId, input) => {
      if (!admission || closingNow) throw new Error("deployment_probe_unavailable");
      admission.assertContext(receiptId, { generation: input.generation, sessionId: input.sessionId, cursor: input.cursor });
      return await withTimeout(10, async () => {
        const { session } = await host.getSession({ caller: input.caller, sessionId: input.sessionId });
        if (session.id !== input.sessionId) throw new Error("deployment_session_mismatch");
        await host.listTurns({ caller: input.caller, sessionId: input.sessionId });
        await host.listPendingApprovals({ caller: input.caller, sessionId: input.sessionId });
        const cursor = await (await host.bus()).head();
        if (cursor < input.cursor || closingNow) throw new Error("deployment_cursor_unavailable");
        return admission.recordContinuity(receiptId, { generation: input.generation, sessionId: input.sessionId, cursor });
      }, () => new Error("STALE: deployment_continuity_probe"));
    },
    acknowledgeDeployment: (receiptId, proof) => {
      if (!admission || closingNow) throw new Error("deployment_ack_unavailable");
      return admission.acknowledge(receiptId, proof);
    },
    acknowledgeBootstrapDeployment: (receiptId, generation) => {
      if (!admission || closingNow) throw new Error("deployment_bootstrap_ack_unavailable");
      admission.acknowledgeBootstrap(receiptId, generation);
    },
  };
}
