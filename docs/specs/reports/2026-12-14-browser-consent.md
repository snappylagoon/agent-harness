Status: complete ordinary session consent API/Host/SDK/UI slice implemented and verified on the feature branch; independent review and C's normal bundled-startup composition remain release gates. No paid model calls, native application launch, user-profile access or main action in this slice.

# Ordinary person-issued visible browser consent

## Gap and resulting behavior

The reviewed visible-browser service already required a person-issued session grant, but its only non-test authorizer was the internal owned-fixture setup. A default loader alone would therefore not make ordinary browser use possible. This slice adds the human entry and preserves the existing native controller, grant reducer, transactional repository/events and registered tool owner.

From a session's **Automation scripts → Browser consent** tab, a person with session Admin can enter exact public origins, choose a bounded expiry, separately enable viewport screenshots, review the actual consent and approve it. Screenshots start off. The list shows approved/revoked/expired/controller-unavailable consent and supports revision-checked revocation. A dirty source draft survives tab changes and resize. Demo/no-controller mode reports unavailable and cannot approve; there is no fixture or alternate-browser fallback.

The actual 390×700 dark/48–36 review image (retained source asset `assets/2026-12-14-browser-consent-review.png`; binary excluded from extraction) is a synthetic UI geometry fixture, not another native/model acceptance. Its SHA-256 is `9344fd5f4ddcf701be313ca7e06e1dbc3e5e0760f52b4ca1bad0e42509d415b6`.

## States, transitions and invariants

| State / trigger | Owning result |
|---|---|
| Absent + human/Admin/current controller/exact origins/unexpired request | Immutable approved grant, screenshots only if explicitly true, internally captured controller/epoch |
| Same request and body | Existing grant; no new row/fact or renewed expiry |
| Same request with different body, including a concurrent collision | Version conflict; one winning grant and one committed fact |
| Approved + expired clock | Derived expired view and no new action admission; no implicit renewal |
| Approved + changed/unavailable controller, or legacy public grant without binding | Derived unavailable view; old consent cannot revive on rotation |
| Approved + person/Admin/current revision revoke | Revoked; queued actions refused, claimed actions uncertain, logical input closed |
| Revoked + duplicate revoke/replay | Remains revoked; no new consent or action replay |
| Retained native page/capture after revoke | Exact cleanup remains held until private native proof; revoke is not exit evidence |
| UI editing → review → saving → editing/failed | One exhaustive local transition function; consent request captured at review, expiry locally scheduled, server validates again |

New canonical preparation/claim after committed revocation is refused. A previously claimed operation may still dispatch before the asynchronous revoked fact arrives, and an atomic DOM action already in progress cannot be undone. The existing native cancellation callback checks future dispatch boundaries once observed. The UI/docs say that already admitted effects may remain uncertain; they do not promise instantaneous OS stop. C confirmed the existing canonical/native linearization and requested no new authority or emitter.

## Public and private boundaries

The three new methods are `browser.grants.list/create/revoke`. REST routes are `GET/POST /api/v1/harness/browser/grants` and `POST /api/v1/harness/browser/grants/{grant_id}/revoke`; the existing registry derives the same local/REST SDK tree. List requires `browser:read` plus session View. Create/revoke require the new canonical `browser:authorize` scope, authenticated person kind, session Admin and matching authenticated Host tenant. The local binding keeps the existing tenant refusal guard; shared admission rejects foreign authenticated tenants first.

Create accepts only session/request IDs, 1–16 distinct canonical public HTTP(S) origins, screenshot permission (default false) and expiry within the existing ten-minute ceiling. Unknown authority fields, wildcard origins, credentials, paths, local/IP/private names, caller/tenant/controller fields and owned-fixture navigation are rejected. The browser-origin schema previously accepted an asterisk as an exact hostname string; this slice explicitly refuses it without widening the shared origin policy. Grant inputs and the trusted controller reference are detached before asynchronous authorization; rotation during that work rolls back the row and its private fact. Stored public grants bind the controller internally. Their public view exposes no controller, capability, fixture/profile, request identity or native receipt.

Twenty retained grant records per session remains the existing ceiling; no automatic renewal/purge framework is added. Revocation can still be requested while native input custody is unavailable. The existing transaction owner handles rollback, durable request uniqueness and bus publication. `BrowserGrantChanged` now invalidates the consent query through the one central app subscription; its existing exact grant-revoke/native cancellation callbacks are preserved. No additional subscription or polling loop was introduced.

No agent grant/admin tool, public local-fixture issuer, raw CDP/evaluator/selector/path/profile endpoint or client lifecycle setter was added. Source execution is still unavailable. Exact-origin navigation permission is not worker/subresource or OS network isolation. Protected application/API exclusion remains native-owned. These controls use the reviewed synthetic DOM semantics, not trusted user activation or reusable account state.

## Verification

Disposable tests exercise the real libSQL storage/API boundary. The registered product tool tests now obtain consent through ordinary `Host.createBrowserGrant` instead of directly seeding the authorization service. They use the actual generation/journal tool registration and candidate native broker transport; their scripted provider/receipts are fixtures, not a new genuine model/browser proof. The existing [genuine DeepSeek v2 proof](2026-12-14-visible-deepseek-v2-verification.md) is preserved and is not relabeled as having used this later consent API.

| Check | Evidence |
|---|---|
| Ordinary REST/local consent, collision/CAS, person/Admin/tenant/scope/session isolation, authority-field injection, controller snapshot/rotation/legacy/unavailable, screenshot denial, expiry/replay, queued/claimed revoke and private-fact rollback | `tests/api/BrowserGrants.test.ts`, 30 cases / 78 assertions; final named output `browser-consent-final-API.log` |
| Ordinary consent → actual registered generation tools → candidate claim/receipt; cancellation, duplicate trusted calls and rollback | `tests/host/BrowserTools.test.ts`; combined earlier API/capture/protocol run 121 passing cases / 4212 assertions |
| Explicit screenshot-enabled ordinary grant through actual storage/capture read/release contracts | Existing `tests/api/BrowserCaptures.test.ts` now uses ordinary Host consent |
| Real REST UI approval/revoke plus Admin refusal; prior source/capture permissions remain intact | `tests/app/AutomationHostUi.test.tsx`, 4 cases / 13 assertions |
| Review is required, screenshots default off, revoke sends expected revision, dirty draft retained, unavailable/foreign response and cached-available foreign refetch refuse and hide old grant summaries | Separate DOM process `tests/app/BrowserConsentUi.test.tsx`, 4 cases / 21 assertions |
| One central grant invalidation plus existing native fact/reconnect/cancel behavior | `BusRefresh` and `BrowserActionConsumer`, 32 cases / 41 assertions |
| Canonical protocol rows/generated public surfaces, strict schema, browser import closure and evidence gate | Registry/BrowserAutomation/Generated and named neighbor/evidence runs; no tool/system text change or evidence-row weakening |
| Types, static app build, docs, guards and English/pseudo source catalogs | Named final logs; existing Vite native-config/chunk-size warnings only |

Actual Orca browser layout checks are retained in [the geometry artifact](assets/2026-12-14-browser-consent-geometry.json): 48 edit/review/approved records cover light/dark, default 40/32 and 48/36 tokens, and 640×240, 1024×320, 390×700 and 640×120 windows. Popup/backdrop containment, every control's scroll/hit reachability, exact row/control heights and dirty-source preservation passed. Twelve further dark/48–36 records cover all four sizes after the final copy/deadline tidy, followed by actual revoke and return-to-draft checks. The final review screenshot was visually inspected.

One initial Orca viewport request exceeded its 30-second command bound. The incomplete first matrix was abandoned; actual completed dimensions were checked before the full replacement matrix. The full 48 records then passed, but the driver's last tab lookup used `Scripts` instead of its observed dirty label `Scripts · Unsaved`; the lookup was corrected and revoke/draft preservation was verified. The final 12-case driver passed without this issue. A draft lifetime test used a 1ms boundary beyond ten minutes that transport elapsed time could legitimately narrow; its negative control was corrected to eleven minutes, with no server policy change. No stale command was left running. All task pages and bounded Vite children were closed, and disposable REST/DB resources were disposed. No whole UI/Bun suite, external service, Docker install or OS/global change was used.

## Typecheck correction after the initial consent commit

Initial consent commit `486033a021758b98fec611552acf129d055e3d40` was **not fully type-clean**. Its final root `tsc --noEmit` failed with TS2769 at `tests/api/BrowserGrants.test.ts:105`: the replay assertion compared a `BrowserActionRecord` against a repository result typed `BrowserAutomationRecord | null`. The earlier completion report incorrectly claimed the final root typecheck passed before its delayed result was collected; that report was explicitly corrected to the coordinator and C. Passing runtime/UI checks do not erase this historical failure. The original named failure remains `browser-consent-ready-root-types.log`.

Exact test correction: `9cd8ab0960d4b284481a063b7ba9976da861a22b`. The test now explicitly throws if the stored row is null or its kind is not `action`, then checks its terminal state and retains the exact replay equality assertion. There is no cast, assertion removal, overload widening, timeout change or product-code change.

Both final statuses were collected before completion: `browser-consent-narrow-root-types.log` records root TypeScript exit **0**, and `browser-consent-narrow-replay-serial.log` records the exact queued/claimed replay tests, **2 passed / 10 assertions**, exit **0**. The first correction test run, performed concurrently with typecheck, hit Bun's existing five-second timeout for the queued case while the claimed case passed; its exit **1** remains in `browser-consent-narrow-replay-test.log`. The unchanged exact test rerun passed serially. This observation does not establish a product defect or prove the underlying timing cause, and no deadline was widened. No app, model, credential or native startup operation was needed.

## Composition handoff

This commit is one complete consent vertical slice over local base `5060559bf35a01808df6f89818e179f743e8c1fc`. It changes only browser consent services/record binding, canonical browser method/scope/state declarations, corresponding Host/binding methods, the existing dialog/central invalidation/demo owner, translated labels, focused tests and specific docs/metadata. SDK operations remain registry-derived. Normal generators produced the additive OpenAPI and English/pseudo/type/catalog outputs; unrelated SelfEdit methods/errors/cost cells and public exports are preserved. No dependency, lockfile, native/bootstrap/custody, Driver or Source-promotion implementation is changed.

The minimal additional release content is this whole consent commit plus the already reviewed typed-browser/service/transaction/tenant/native/capture/parent prerequisites listed in the v2 handoff. C owns normal bundled bootstrap/profile/provider continuity and its normal startup acceptance. Default/release availability must be assessed on that composed, reviewed closure; this consent slice does not turn an unavailable loader into an active one. The coordinator owns final complete-job review/integration. Do not merge the entire experimental ancestry or unfinished full SelfEdit Driver/Source work under this consent feature, and do not claim arbitrary Playwright source execution or a paid-model rerun from these fixture tests.
