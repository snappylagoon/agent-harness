# Agent Harness HTTP adapters

Bun serves the fixed REST method catalogue through `Rest.ts` and `Dispatcher.ts`.
`Bindings.ts`, feature modules and `HOST_STREAMS` explicitly map contracts to host
operations. Plugins cannot register arbitrary HTTP handlers. Zod schemas in
`@agent-harness/protocol/transport` validate inputs and results; OpenAPI uses the
same route, schema, error and scope definitions.

`GET /swagger.json` returns raw OpenAPI 3.1 JSON, without a Harness envelope.
`GET /docs` returns a separate HTML route reference that works offline without
scripts or CDN assets. Both support HEAD and configured CORS and are read only.
The specification describes the Harness catalogue, not the separate model API.

Machine bearer credentials resolve through the existing host authenticator.
The dispatcher checks tenant and method scope before the feature binding; host
session policies still authorize each resource. Genspire login sessions, refresh
rotation, logout and collaboration roles belong to Genspire. No implicit tenant
or account mapping enables shared access.

Ordinary REST success is `{ok:true,data}`; failures are
`{ok:false,error:{code,message,details}}`, with protocol and request ID headers.
Binary, NDJSON and model API responses retain their existing formats. POST, PUT
and PATCH carry JSON bodies; GET and DELETE use path and query parameters.

Focused offline checks (run by Astra from this Git root):

```sh
bun test apps/agent-harness-api/tests/Wave11B.test.ts packages/protocol/tests/Wave11B.test.ts sdks/agent-harness-client-sdk/tests/Wave11BTransport.test.ts
```

Storage acceptance remains separate: transactional receipts, authorized replay,
permission generations, retention, resync and file lifecycle need the Wave 11A
storage adapters and disposable database tests. Transport fixtures do not prove
those guarantees or Genspire production authorization.

WebSocket cancellation uses `{ctl:"cancel",id}` while a request or subscription
setup is in flight, then `{ctl:"unsubscribe",sub}` after subscription admission.
Disconnect aborts both sets of owned work. Feature bindings receive an abort
signal; cancellation never promises to undo an already committed mutation.
Strict control-frame validation rejects malformed cancellation. Existing token
revalidation, tenant admission and resource policies remain in force.
A subscription's request ID stays reserved until that subscription closes. This
lets request cancellation reach setup even when its admission response is already
in transit. Clients should use unique request IDs and unsubscribe admitted streams.
