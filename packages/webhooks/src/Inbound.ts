import { type Bus, externalEventType } from "@agent-harness/event-bus";
import type { InboundHookRecord, IWebhookStore } from "@agent-harness/storage";
import { type SecretPort, WEBHOOK_SOURCE_PREFIX } from "./Service";
import { DEFAULT_TOLERANCE_SECONDS, generateSecret, verify } from "./Signature";

/** The largest body an inbound hook takes (bytes); a larger one is refused with 413. */
export const INBOUND_MAX_BODY_BYTES = 65536;
/** How long a `webhook-id` is remembered: far longer than twice the timestamp window, so a replay inside the window is always caught. */
export const INBOUND_SEEN_TTL_MS = 24 * 60 * 60 * 1000;
export const INBOUND_HOOK_NAME = /^[a-z0-9_-]{1,64}$/;

export const InboundHeader = {
  Id: "webhook-id",
  Timestamp: "webhook-timestamp",
  Signature: "webhook-signature",
} as const;

/** What `receive` decided, with the HTTP status the API answers. */
export const InboundOutcome = {
  Accepted: "accepted",
  NotFound: "not_found",
  TooLarge: "too_large",
  Unauthorized: "unauthorized",
  Repeated: "repeated",
} as const;
export type InboundOutcome = (typeof InboundOutcome)[keyof typeof InboundOutcome];

export type InboundResult = { outcome: InboundOutcome; status: number };

const STATUS: Record<InboundOutcome, number> = {
  [InboundOutcome.Accepted]: 202,
  [InboundOutcome.NotFound]: 404,
  [InboundOutcome.TooLarge]: 413,
  [InboundOutcome.Unauthorized]: 401,
  [InboundOutcome.Repeated]: 409,
};

const result = (outcome: InboundOutcome): InboundResult => ({ outcome, status: STATUS[outcome] });

export type InboundWebhooksOptions = {
  store: IWebhookStore;
  bus: Bus;
  secrets: SecretPort;
  now?: () => number;
  seenTtlMs?: number;
  toleranceSeconds?: number;
};

/** A header value by name, whatever the case of the key (a plain record or `Headers`). */
export type InboundHeaders = Headers | Record<string, string | undefined>;

function header(headers: InboundHeaders, name: string): string | undefined {
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) {
      return value;
    }
  }
  return undefined;
}

/** The body as the event's `data`: the parsed JSON object, or `{ raw }` when it is not a JSON object. */
function bodyData(body: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(body) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // not JSON: kept as text
  }
  return { raw: body };
}

/** Inbound hooks: `POST /api/v1/hooks/<name>` verified by its signature, published once on the bus. */
export class InboundWebhooks {
  private readonly now: () => number;

  constructor(private readonly options: InboundWebhooksOptions) {
    this.now = options.now ?? Date.now;
  }

  private iso(at = this.now()): string {
    return new Date(at).toISOString();
  }

  /** The secret is returned here once; only its reference is stored. */
  async create(input: { name: string; enabled?: boolean }): Promise<{ hook: InboundHookRecord; secret: string }> {
    if (!INBOUND_HOOK_NAME.test(input.name)) {
      throw new InboundHookNameError(input.name);
    }
    if ((await this.options.store.getInboundHook(input.name)) !== null) {
      throw new InboundHookExistsError(input.name);
    }
    const secret = generateSecret();
    const secretRef = await this.options.secrets.set(`webhook-in-${input.name}`, secret);
    const hook: InboundHookRecord = {
      name: input.name,
      secretRef,
      eventType: externalEventType(input.name),
      enabled: input.enabled ?? true,
      createdAt: this.iso(),
    };
    await this.options.store.createInboundHook(hook);
    return { hook, secret };
  }

  list(): Promise<InboundHookRecord[]> {
    return this.options.store.listInboundHooks();
  }

  async remove(name: string): Promise<boolean> {
    const current = await this.options.store.getInboundHook(name);
    if (!current) {
      return false;
    }
    await this.options.store.deleteInboundHook(name);
    await this.options.secrets.delete(current.secretRef);
    return true;
  }

  /**
   * One delivery. The signature is checked before the seen-id table is touched, so a forger cannot burn ids; the event
   * carries the body (already capped) and nothing of the secret.
   */
  async receive(name: string, headers: InboundHeaders, rawBody: Uint8Array | string): Promise<InboundResult> {
    const { store } = this.options;
    const hook = await store.getInboundHook(name);
    if (!hook?.enabled) {
      return result(InboundOutcome.NotFound);
    }
    const bytes = typeof rawBody === "string" ? new TextEncoder().encode(rawBody) : rawBody;
    if (bytes.byteLength > INBOUND_MAX_BODY_BYTES) {
      return result(InboundOutcome.TooLarge);
    }
    const id = header(headers, InboundHeader.Id);
    const timestamp = header(headers, InboundHeader.Timestamp);
    const signature = header(headers, InboundHeader.Signature);
    if (!id || !timestamp || !signature) {
      return result(InboundOutcome.Unauthorized);
    }
    const secret = await this.options.secrets.get(hook.secretRef);
    const body = typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);
    const now = this.now();
    if (
      secret === null ||
      !(await verify({
        secret,
        id,
        timestamp,
        body,
        signature,
        nowSeconds: Math.floor(now / 1000),
        toleranceSeconds: this.options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS,
      }))
    ) {
      return result(InboundOutcome.Unauthorized);
    }
    await store.purgeSeen(this.iso(now));
    if (!(await store.markSeen(name, id, this.iso(now + (this.options.seenTtlMs ?? INBOUND_SEEN_TTL_MS)), this.iso(now)))) {
      return result(InboundOutcome.Repeated);
    }
    await this.options.bus.publish({
      type: hook.eventType,
      source: `${WEBHOOK_SOURCE_PREFIX}${name}`,
      subject: null,
      data: bodyData(body),
    });
    return result(InboundOutcome.Accepted);
  }
}

export class InboundHookNameError extends Error {
  constructor(name: string) {
    super(`'${name}' is not a hook name (lower case letters, digits, '_' and '-', 1 to 64)`);
  }
}

export class InboundHookExistsError extends Error {
  constructor(name: string) {
    super(`the inbound hook '${name}' exists already`);
  }
}
