import { createAiClient, createClient, createEndpointRef } from "@agent-harness/client-sdk";
import type { AgentClient, Endpoint } from "@agent-harness/client-sdk";
import { createSwapChannel } from "../connection/Swap";

export type ManagedProcess = { readonly pid: number; readonly createdAt: string };
export type ManagedContext =
  | { readonly kind: "bootstrap" }
  | { readonly kind: "job"; readonly jobId: string; readonly attempt: number; readonly supervisorReceiptId: string; readonly sessionId: string; readonly cursor: number; readonly turnIds: readonly string[]; readonly approvalIds: readonly string[] };
export type ManagedDesktopOffer = {
  readonly version: 1; readonly clientTier: "desktop" | "api_fixture"; readonly connectionRef: string; readonly generation: number; readonly process: ManagedProcess;
  readonly owner: ManagedProcess; readonly sourceGeneration: number; readonly leaseGeneration: number;
  readonly artifactDigest: string; readonly buildId: string; readonly context: ManagedContext;
};
export type ManagedDesktopAck = { readonly connectionRef: string; readonly generation: number; readonly process: ManagedProcess; readonly context: ManagedContext };
export type ManagedDesktopPort = {
  bootstrap(signal: AbortSignal): Promise<ManagedDesktopOffer>;
  resolve(offer: ManagedDesktopOffer, signal: AbortSignal): Promise<Endpoint>;
  observe(offer: ManagedDesktopOffer, signal: AbortSignal): Promise<{ phase: "probation" | "open"; acceptedUserWrites: boolean; releaseConfirmed:boolean }>;
  acknowledge(offer: ManagedDesktopOffer, signal: AbortSignal): Promise<ManagedDesktopAck>;
  shutdown(signal: AbortSignal): Promise<void>;
};
export type ManagedDesktopEvent = { readonly kind:"offer"|"released"; readonly revision:number; readonly offer:ManagedDesktopOffer } | { readonly kind:"restarted" } | { readonly kind:"failed"; readonly code:"owner_unconfirmed" };
export type ManagedDesktopConnectionPort = ManagedDesktopPort & { connect(receive:(event:ManagedDesktopEvent)=>void):Promise<()=>Promise<void>> };
export const ManagedDesktopPhase = { Detached: "detached", Binding: "binding", Verified: "verified", Ready: "ready", Failed: "failed", Closed: "closed" } as const;
// Transitions (phase -> event -> phase):
//   detached --verify--> binding --bound--> verified --acceptReleased--> ready
//   binding --bind error--> failed
//   verified | ready | failed --reconnect (host restarted)--> detached (offer forgotten, swap pending)
//   any --close--> closed (reconnect is refused there)
type State =
  | { phase: "detached" | "closed" }
  | { phase: "binding"; offer: ManagedDesktopOffer; operation: Promise<ManagedDesktopAck> }
  | { phase: "verified" | "ready"; offer: ManagedDesktopOffer; ack: ManagedDesktopAck }
  | { phase: "failed"; offer: ManagedDesktopOffer; step: ManagedDesktopBindStep };
const ManagedDesktopBindStep = { Resolve:"resolve", Admission:"admission", Health:"health", Metadata:"metadata", Context:"context", Recheck:"recheck", Acknowledge:"acknowledge" } as const;
type ManagedDesktopBindStep = typeof ManagedDesktopBindStep[keyof typeof ManagedDesktopBindStep];
class BindFailure extends Error { constructor(readonly step:ManagedDesktopBindStep){super("managed_desktop_continuity_unconfirmed");} }
const identifier = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
function identity(value: ManagedProcess): boolean { return value && positive(value.pid) && typeof value.createdAt === "string" && /^[0-9]{1,24}$/.test(value.createdAt); }
function sameProcess(a: ManagedProcess, b: ManagedProcess): boolean { return a.pid === b.pid && a.createdAt === b.createdAt; }
function sameOffer(a: ManagedDesktopOffer, b: ManagedDesktopOffer): boolean { return JSON.stringify(a) === JSON.stringify(b); }
export function managedDesktopOffer(input: ManagedDesktopOffer): ManagedDesktopOffer {
  if (!input || input.version !== 1 || (input.clientTier!=="desktop"&&input.clientTier!=="api_fixture") || !identifier(input.connectionRef) || !positive(input.generation) || !identity(input.process) || !identity(input.owner) || !positive(input.sourceGeneration) || !positive(input.leaseGeneration) || !/^[a-f0-9]{64}$/.test(input.artifactDigest) || !identifier(input.buildId)) throw new Error("managed_desktop_offer_invalid");
  const context = input.context;
  if (context?.kind !== "bootstrap" && (context?.kind !== "job" || !identifier(context.jobId) || !positive(context.attempt) || !identifier(context.supervisorReceiptId) || !identifier(context.sessionId) || !Number.isSafeInteger(context.cursor) || context.cursor < 0 || !Array.isArray(context.turnIds) || !Array.isArray(context.approvalIds) || context.turnIds.length > 32 || context.approvalIds.length > 32 || !context.turnIds.every(identifier) || !context.approvalIds.every(identifier))) throw new Error("managed_desktop_context_invalid");
  return {
    version: 1, clientTier: input.clientTier, connectionRef: input.connectionRef, generation: input.generation, process: { pid: input.process.pid, createdAt: input.process.createdAt }, owner: { pid: input.owner.pid, createdAt: input.owner.createdAt }, sourceGeneration: input.sourceGeneration, leaseGeneration: input.leaseGeneration, artifactDigest: input.artifactDigest, buildId: input.buildId,
    context: context.kind === "bootstrap" ? { kind: "bootstrap" } : { kind: "job", jobId: context.jobId, attempt: context.attempt, supervisorReceiptId: context.supervisorReceiptId, sessionId: context.sessionId, cursor: context.cursor, turnIds: [...context.turnIds], approvalIds: [...context.approvalIds] },
  };
}
export class ManagedSidecarManager {
  private state: State = { phase: "detached" };
  private readonly lifetime = new AbortController();
  private readonly ref = createEndpointRef({ baseUrl: "http://127.0.0.1:1", token: "" });
  readonly client: AgentClient;
  readonly ai = createAiClient({ endpoint: this.ref });
  readonly swap = createSwapChannel(this.ref);
  private readonly clientTier: "desktop" | "api_fixture";
  constructor(private readonly native: ManagedDesktopPort, options: { fetch?: typeof fetch; timeoutMs?: number; clientTier?: "desktop" | "api_fixture" } = {}) {
    this.clientTier=options.clientTier??"desktop";
    this.timeoutMs = options.timeoutMs ?? 10000;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 30000) throw new Error("managed_desktop_timeout_invalid");
    this.client = createClient({ endpoint: this.ref, ...(options.fetch ? { fetch: options.fetch } : {}) });
  }
  private readonly timeoutMs: number;
  get phase(): State["phase"] { return this.state.phase; }
  get failureStep():ManagedDesktopBindStep|null {return this.state.phase==="failed"?this.state.step:null;}
  get offer(): ManagedDesktopOffer | null { return "offer" in this.state ? structuredClone(this.state.offer) : null; }
  private signal(signal?: AbortSignal): AbortSignal { return AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.timeoutMs), ...(signal ? [signal] : [])]); }
  private async bounded<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted(); let abort!: () => void;
    try { return await Promise.race([operation, new Promise<never>((_, reject) => { abort = () => reject(new Error("managed_desktop_cancelled")); signal.addEventListener("abort", abort, { once: true }); })]); }
    finally { signal.removeEventListener("abort", abort); }
  }
  async start(signal?: AbortSignal): Promise<ManagedDesktopAck> { const scoped = this.signal(signal); return this.verify(await this.bounded(this.native.bootstrap(scoped), scoped), scoped); }
  verify(input: ManagedDesktopOffer, signal?: AbortSignal): Promise<ManagedDesktopAck> {
    const offer = managedDesktopOffer(input); const state = this.state;
    if(offer.clientTier!==this.clientTier)return Promise.reject(new Error("managed_desktop_client_tier_refused"));
    if (state.phase === "closed") return Promise.reject(new Error("managed_desktop_closed"));
    if (state.phase === "binding") return sameOffer(state.offer, offer) ? state.operation.then((ack) => structuredClone(ack)) : Promise.reject(new Error("managed_desktop_binding_busy"));
    if ((state.phase === "verified" || state.phase === "ready") && sameOffer(state.offer, offer)) return Promise.resolve(structuredClone(state.ack));
    if ("offer" in state && (offer.generation <= state.offer.generation || offer.leaseGeneration < state.offer.leaseGeneration || offer.sourceGeneration < state.offer.sourceGeneration)) return Promise.reject(new Error("managed_desktop_offer_stale"));
    this.swap.markPending();
    const scoped = this.signal(signal);
    const binding: Extract<State, { phase: "binding" }> = { phase: "binding", offer, operation: Promise.resolve().then(() => this.bounded(this.bind(offer, scoped), scoped)).then((ack) => {
      if (this.state !== binding) throw new Error("managed_desktop_binding_stale");
      this.state = { phase: "verified", offer, ack }; return structuredClone(ack);
    }).catch((error:unknown) => {
      if (this.state === binding) this.state = { phase: "failed", offer, step:error instanceof BindFailure?error.step:ManagedDesktopBindStep.Resolve };
      throw new Error("managed_desktop_continuity_unconfirmed");
    }) };
    this.state = binding;
    return binding.operation;
  }
  private async bind(offer: ManagedDesktopOffer, signal: AbortSignal): Promise<ManagedDesktopAck> {
    let step:ManagedDesktopBindStep=ManagedDesktopBindStep.Resolve;
    try{
    const endpoint = await this.native.resolve(offer, signal);
    if (!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(endpoint.baseUrl) || !endpoint.token || endpoint.token.length > 4096) throw new Error("managed_desktop_endpoint_refused");
    this.ref.set(endpoint);
    step=ManagedDesktopBindStep.Admission;const admission=await this.native.observe(offer,signal);
    const probation=admission.phase==="probation"&&!admission.acceptedUserWrites;
    if(!probation&&!(admission.phase==="open"&&admission.acceptedUserWrites&&admission.releaseConfirmed))throw new Error("managed_desktop_admission_unconfirmed");
    step=ManagedDesktopBindStep.Health;const health = await this.client.meta.health({}, { signal });
    step=ManagedDesktopBindStep.Metadata;const meta = await this.client.meta.info({}, { signal });
    if (health.buildId !== offer.buildId || meta.buildId !== offer.buildId) throw new Error("managed_desktop_build_stale");
    const context = offer.context;
    step=ManagedDesktopBindStep.Context;
    if (probation && context.kind === "job") {
      const session = await this.client.sessions.get({ sessionId: context.sessionId }, { signal });
      const turns = await this.client.turns.list({ sessionId: context.sessionId }, { signal });
      const approvals = await this.client.approvals.list({ sessionId: context.sessionId }, { signal });
      const events = await this.client.events.read({ types: ["**"], after: Math.max(0, context.cursor - 1), limit: 1 }, { signal });
      if (session.session.id !== context.sessionId || context.turnIds.some((id) => !turns.items.some((turn) => turn.id === id)) || context.approvalIds.some((id) => !approvals.items.some((ask) => ask.id === id)) || events.head < context.cursor || (context.cursor > 0 && !events.events.some((event) => event.seq === context.cursor))) throw new Error("managed_desktop_retained_state_missing");
      for (const turnId of context.turnIds) {
        const turn = await this.client.turns.get({ sessionId: context.sessionId, turnId }, { signal });
        if (turn.turn.id !== turnId || turn.turn.sessionId !== context.sessionId) throw new Error("managed_desktop_turn_stale");
      }
    }
    step=ManagedDesktopBindStep.Recheck;const observed = await this.native.observe(offer, signal);
    signal.throwIfAborted();
    if(probation?(observed.phase!=="probation"||observed.acceptedUserWrites):(observed.phase!=="open"||!observed.acceptedUserWrites||!observed.releaseConfirmed))throw new Error("managed_desktop_admission_changed");
    step=ManagedDesktopBindStep.Acknowledge;const ack = await this.native.acknowledge(offer, signal);
    if (ack.connectionRef !== offer.connectionRef || ack.generation !== offer.generation || !sameProcess(ack.process, offer.process) || JSON.stringify(ack.context) !== JSON.stringify(offer.context)) throw new Error("managed_desktop_ack_stale");
    return { connectionRef: offer.connectionRef, generation: offer.generation, process: { ...offer.process }, context: structuredClone(context) };
    }catch{throw new BindFailure(step);}
  }
  /** The host was replaced by a fresh owner and engine: forget the old offer so its generation rule does not refuse the new one, and show the restarting state until the next release. */
  reconnect(): void {
    const phase = this.state.phase;
    if (phase !== "verified" && phase !== "ready" && phase !== "failed") throw new Error("managed_desktop_reconnect_refused");
    this.state = { phase: "detached" }; this.swap.markPending();
  }
  async acceptReleased(input: ManagedDesktopOffer, signal?: AbortSignal): Promise<void> {
    const offer = managedDesktopOffer(input); const state = this.state;
    if ((state.phase !== "verified" && state.phase !== "ready") || !sameOffer(state.offer, offer)) throw new Error("managed_desktop_release_stale");
    const scoped = this.signal(signal); const observed = await this.bounded(this.native.observe(offer, scoped), scoped);
    if (observed.phase !== "open" || !observed.acceptedUserWrites || !observed.releaseConfirmed || this.state !== state) throw new Error("managed_desktop_release_unconfirmed");
    this.state = { phase: "ready", offer, ack: state.ack }; this.swap.provide(this.ref.current());
  }
  async close(): Promise<void> { this.lifetime.abort(); this.state = { phase: "closed" }; await this.client.close(); }
  async shutdown(signal?: AbortSignal): Promise<void> { const scoped = this.signal(signal); await this.bounded(this.native.shutdown(scoped), scoped); await this.close(); }
}
