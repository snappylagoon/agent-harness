// The public entry of the API app (docs/API_SERVER.md): the in-process dispatcher both transports call, the server, and the table
// that binds protocol methods to host calls.
export { createDispatcher } from "./Dispatcher";
export type { DispatchInput, DispatchOutput, Dispatcher, DispatcherOptions, SubscribeInput, Subscription } from "./Dispatcher";
export { HOST_BINDINGS, HOST_STREAMS } from "./Bindings";
export type { Binding, Params, StreamBinding } from "./Bindings";
export { Download } from "./Context";
export type { ByteRange, CallContext } from "./Context";
export { ApiError, describeError, statusOfCode } from "./Errors";
export type { ErrorResult } from "./Errors";
export { authenticate, bearerToken, localCaller, scopeAllows } from "./Auth";
export type { ApiCaller } from "./Auth";
export { SHUTDOWN_PATH, startApiServer } from "./Server";
export type { ApiServer, ApiServerOptions } from "./Server";
export { DEPLOYMENT_BOOTSTRAP_ENV, DEPLOYMENT_GENERATION_ENV, DEPLOYMENT_RECEIPT_ENV, DeploymentAdmission, DeploymentAdmissionPhase, DeploymentPurpose } from "./DeploymentAdmission";
export type { DeploymentContinuity } from "./DeploymentAdmission";
export type { RequestLog } from "./Rest";
export type { StreamItem } from "./Streams";
export { DEFAULT_WS_OPTIONS } from "./Ws";
export { WS_START, wsRoute, wsStep } from "./WsConnection";
export type { WsConn, WsConnEvent, WsRoute } from "./WsConnection";
export type { WsOptions } from "./Ws";
export { SERVER_VERSION, UNKNOWN_BUILD_ID, buildId, formatBuildId, gitBuildId, givenBuildId } from "./Version";
export { localTransport } from "./Local";
export type { LocalTransport } from "./Local";
export { Lines } from "./Context";
export { handleV1, isV1Path, matchV1 } from "./v1/Router";
export type { V1Deps, V1Options } from "./v1/Router";
export { HEADER_GENERATION_ID, V1Path, V1RouteId } from "./v1/Paths";
export { WEB_ACTIVE_FILE, parseWebPointer, resolveWebBundle, serveWebBundle } from "./WebBundle";
export type { WebBundle, WebIo, WebPointer } from "./WebBundle";
export { createDeploymentControl, installDeploymentControl, deploymentControlRequestSchema, deploymentControlReplySchema, DeploymentControlKind, DEPLOYMENT_CONTROL_EVENT } from "./DeploymentControl";
export type { DeploymentControlRequest, DeploymentControlReply } from "./DeploymentControl";
export { readDeploymentWitness } from "./Preflight";
/** Trusted native embedding ports; these do not add any public API install route. */
export { createBrowserControllerBridge } from "./native/BrowserController";
export type { BrowserControllerRelay, BrowserControllerOperation } from "./native/BrowserController";
export { privateBrowserLifecycle, type NativeOwnerAssertion } from "./native/BrowserCustody";
/** Fixed private metadata transport; no ordinary-token registration route. */
export { createSelfEditDiscoveryBridge, SelfEditDiscoveryPrivatePath, SELF_EDIT_DISCOVERY_CAPABILITY_HEADER, SelfEditDiscoveryPrivateKind, selfEditDiscoveryRegistrationSchema } from "./native/SelfEditDiscovery";
export type { SelfEditDiscoveryRegistration } from "./native/SelfEditDiscovery";
