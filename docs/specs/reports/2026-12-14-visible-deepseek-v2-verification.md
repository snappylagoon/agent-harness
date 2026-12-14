Status: independently verified complete bounded typed visible-browser acceptance on the real Windows debug-selector app at 86fa94cf490d41fd44a6135ee72a10e0ba3a798a; default/release activation and arbitrary Playwright source execution remain unavailable. No new model calls were made for this verification.

# Genuine visible DeepSeek v2: trace and release handoff

## Scope and evidence

The sole retained-parent/app owner ran one authorized corrected attempt under `self-edit-supervisor/work/self-edit-supervisor/real-model-deepseek-v2`. Source is `86fa94cf490d41fd44a6135ee72a10e0ba3a798a`, composing report-first `07f629e` and the task-user wording correction `e06c058`. The reviewed native app artifact remained unchanged. This verification used only the saved publication, sanitized Engine/parent evidence, the exact disposable SQLite database opened read-only, and the retained task PNG. It did not launch a server/app, resolve a credential, read environment/dotenv, call a provider or drive a browser.

The [safe verification result](assets/2026-12-14-visible-deepseek-v2-verification.json) records independently recalculated receipt joins and hashes. The saved actual viewport PNG (retained source asset `assets/2026-12-14-visible-deepseek-v2.png`; binary excluded from extraction) was copied byte-for-byte, checked for signature/IHDR/size/hash, and visually inspected: the field contains `orca` and the result reads `PASS: orca`. It is a viewport capture, not a full app-window screenshot. The parent separately attests actual selected visible Chat before `start.once` and generation, and main/content process/profile separation.

| Pinned evidence | SHA-256 |
|---|---|
| Task `publication.json` | `6715e4719fc8f4b35a83238dc4b646b7f0fe8f25e9dc64a4e5199e3dd6b4854e` |
| Parent root `evidence.json` | `ee7e3ac304e073c437a57454ca1c60559a59dfbd8daad4fa5a67aac49b36a630` |
| Actual Engine final `data/engine/acceptance/evidence.json` | `7f85b10bbddbc2e21fb04896ac43f83a6d6aeb48cca6946274a845df407d03c5` |
| Engine pre-drain `model.done.json` | `448a78a01cc33bb1ba6719f4fb895c93580b14c26a1bc6aeeda97a88931b0902` |
| Reference-only configuration | `875886443bb48a2d6218a4156cffe8cad4afbabfacc3ddbe0907537baaf0e3dd` |
| Matching Engine manifest | `724d841c83e085d85762683956433430143657139ed1c491012129133dbe377f` |
| Engine script | `ae4749509bb4791d7c7014f3876b5f782ab8a0a8292b5f3ce315e3ddd52ce4cc` |
| Reviewed native app | `765e71db4cb9ba967c57fb5eb68ecc7ad187b50bc9d79498da7899514ea6ae37` |

Retained helper/outer bytes, driver/Engine manifests, script entries, native asset and configuration hashes were checked against the publication. The parent result's model object exactly equals the actual Engine **post-drain** evidence, not the earlier `model.done` object. The v1 [failed baseline](2026-12-14-visible-deepseek-v1-acceptance.md) remains unchanged: 19 calls/20 tools/48.1s, omitted explicit navigation, failed full criterion. V2 required no system/tool text changes, validator relaxation, manually manufactured calls or automatic retry.

## Actual model and authority

| Item | Verified value |
|---|---|
| Model / provider / all wire IDs | `deepseek:deepseek-flash` / `deepseek` / `deepseek-flash` |
| Provider calls / recorded tools / native actions | 19 / 20 / 15 |
| Elapsed to model evidence / turn | 43,725ms / `final_answer` |
| Bounds | 24 model calls, 26 tools, 240 seconds, 60,000 tokens; no chained retries |
| Permissions | Manual mode, 12 explicit fixture-tool allow rules, zero approval asks, 13 recorded decisions |
| Session / turn | `ad05f0c7-fabf-4ebb-8b77-fae87cb220eb` / `51b6c6c3-d03c-4aa8-a335-ad5221629bb2` |
| Runtime execution | Typed visible controls; arbitrary source execution unavailable and not attempted |

Configured offering metadata was captured without a credential value. The reviewed one-shot Rust outer resolved only the authorized existing `secret:env:DEEPSEEK_API_KEY` reference into the exact verified engine. Neither desktop/WebView environment inheritance nor a public secret endpoint was used. This report independently checks the captured configuration/closure and actual provider IDs; credential-admission mechanics rely on the separately reviewed canary/native transport, not a new secret read here.

## Independently recalculated trace

The read-only query was restricted to this session's `browser_automation_records`, this turn's `session_tool_calls`, and its automation document/blob history. Re-running `browserModelEvidence` on those actual stored records reproduced the saved tool receipt projections, trusted turn/call request-key joins, ordered FAIL-to-PASS snapshots and subsequent capture-manifest lookup. There are zero orphan native actions. Two failed `browser_click` calls have no native action row; fresh snapshots follow at steps 6 and 13. Their precise errors are not present in the sanitized summary, so no specific stale-reference cause is claimed. The meaningful deterministic wrong-answer correction is proven independently.

| Step | Actual action and receipt |
|---|---|
| 1 | Catalogue create; `browser_open` -> `99bf44a8-f50f-4338-a023-797f7ddc6dba`, `opened` |
| 2 | `browser_navigate` -> `62474a88-8515-44c3-a6a1-3e892d2ea2b7`, `opened`; same authorized URL, page epoch **1 -> 2**, different document ID |
| 3-15 | Fresh snapshots, wrong text, actual FAIL, Reset, corrected text and actual PASS; intervening failed calls were observed, not counted as native success |
| 16 | Catalogue update and `browser_screenshot` -> `1b0f7679-c754-4d82-869f-fb9324f58b97`, `screenshot` |
| 17 | `browser_capture_get` matches the actual stored PNG manifest after PASS |
| 18 | `browser_close` -> `2bef2630-2c19-4e62-bdb6-c9660dc0ad40`, `closed` |

The 19th provider call completed the final answer. All seven required native kinds have actual successful terminal receipts. Open is not relabeled as navigate. The two immutable source blobs decode to distinct exact UTF-8 SHA-256 values: revision 1 `1bff3465cd4b51c3baa2fb393d1c3082c998b879070d18c3a0577674eb112296`, revision 2 `a211fe64a0959a922517d920bf082b8cb92addba1289abaa2a83a148773c47e4`. The current catalogue row matches revision 2. Saving those bytes did not execute them.

Capture `bc_1b0f7679-c754-4d82-869f-fb9324f58b97` binds the screenshot action, page and session. Its actual content-addressed PNG is **28,042 bytes, 636 by 760**, SHA-256 `1ccfbe52060da9a0f1eda37c7bcd2ecd40a263f8866681119428f37fbb6c94ae`. The model inspected the manifest; the verifier inspected pixels. This is not a claim that the model received image bytes or performed vision.

## Orderly cleanup

`model.done` still has retainedListeners=1 before drain and is not the final custody proof. Engine final state is `model_flow_and_host_custody_drained_parent_ack_still_required`, with retainedListeners=0, retainedPages=0, retainedNativePages=0, retainedNativeCaptures=0. Root evidence includes exactly that final object plus matching parent facts:

- Main app PID 34188/birth `134417177001677048`, main browser 11012/birth `134417177006190263`.
- Separate automation browser 17564/birth `134417177133148862`, instance `0a652c15-434f-425c-8842-e5fc01ce538f`, different task UDF.
- Cleanup for that exact instance/process birth has `nativeClosed:true` and `parentAcknowledged:true`.
- Normal SDK ACK=1, release=1, selected visible Chat, outer closed, native shutdown closed and both retained jobs observed `STOPPED`; no failure file.

The runner checked actual job handles through the owned observer rather than inferring exit from old PID disappearance. This verification validates those saved exact facts and their source predicates; it does not treat an unrelated later process with the same PID as evidence. No command went stale in this verification. Task evidence, captured PNG and disposable database are intentionally retained proof artifacts, not running custody.

## API and release inventory

The complete typed flow spans canonical `protocol/BrowserAutomation`, session reducer/repository and grant policy, Host generation tools/relay/FileStore capture owner, authenticated pending/capture SDK methods, the existing transactional bus and central app consumer, native page/profile owner and retained parent capability/cleanup. It requires the reviewed tenant admission and generation transaction facades. Public SDK methods are `browser.actions.pending`, `browser.captures.get/list/read/promote`; native claim/receipt/capture/release/page-release are five fixed private routes, not model/API lifecycle setters. Models cannot mint grants, submit receipts, attach to user profiles or obtain CDP/evaluator access. Capture promotion is explicit normal attachment policy.

| Required content owner | Exact implementation anchors (composition references, not blind cherry-pick instructions) |
|---|---|
| Canonical browser types / private bridge | `bff2907d3ec2bf7e8ea9b9b54e6ec8ae5e592253`, `d973dade0245001acd65a1c680ea5f479d569b76` |
| Durable browser broker / page cleanup / owned listener / PNG / registered tools | `0379da299a255b078ddfae15013492ec0060af29`, `399628a428c65355f8720e0e50f5e5e56af41c7c`, `fd60d2c3c0b732268ed24c0525ced593778c1b77`, `63626454c60b383b1e02539f024849cba11df84d`, `cab0752836732f8a4fd3019d236fb73236ba322a` |
| Reviewed shared generation/tenant prerequisites | `ec7aeb3984db6420adcd6078ac181dd830aa7c23`, `6dcf90e2f17aea0fca55727f93abd1bedc309a25`, `168ce43dd5fb7c647632d036b4f7b47b4232b7a5`; explicit automation/browser repository facade entries preserved |
| Native original-node actions/navigation, PNG drain and fresh-profile corrections | `47c4106cf1597c3bda6e5da6d168832609e08685`, `a8f2aeb1338fb53920abe13d093109b26de9632c`, `b09b79234f03ae34cf1fc379cbf797df503c04af`, `dc0f7d714c0a325d3345a9e771d774bd07c7da4a`, `d5c31ee6a7cfde0d23fd2cc6092ff5e8d3998e33` |
| Source/capture UI and post-release issuance | `e0757247b48977830d42b80b50d5d025bf10ff72`, `a497e1149481375cc1b2703c583bf5e659a14e54` |
| Same-Host evidence/closed fixture args/failure custody/fixed Serve options/explicit navigation | `cd664c55d47e8cc8f076179d025e3762085e152f`, `501394cfa423f62055274b518cd4c169b86ff5bc`, `ea1b5fee1501da5c38e99c5039e7adf70adb4aa6`, `c5b184dd5b4de1e9e41f71525f186206a1de3ab8`, `e06c058c8977ea9e2e67f8eb1d35fceeeefa4596` |
| Debug canary and one-shot model custody | `e97fd905e4319c679789a06e47aa4d4f34af2271`, `b13f1d4ea00f0e24f38054abb55fe58200c01591`, `bf341db8cbaa360312118d044f75795c6ee103b2`, `ba8bdb848fbeb650c15a5fe02809e995fe64b4af` |

The exact proven closure is 86fa94c, but its ancestry also contains unfinished full SelfEdit Driver/Source work. It is not a merge recipe. The retained-parent owner must provide the minimal reviewed shared install/rotation/Closing-control content inventory and coordinate its extraction/composition before release. Ordinary `NativeDesktopState` remains unavailable; only explicit reviewed debug-selector provisioning supplies the measured installation. There is no production-enabling instruction, normal-token fallback or user-runnable default launcher supplied by this report. Full SelfEdit job orchestration/usage/Source promotion and arbitrary-code runner activation are excluded from this typed-browser acceptance and must not be merged as partial jobs under its name.

## Practical limits

This is one real Windows/configured-DeepSeek acceptance, not cross-platform or broad reliability proof. Basic actions are synthetic DOM operations without trusted user activation; password/file inputs and activation-sensitive flows are unsupported, text inserts at the current selection, and uncertain mutations never replay automatically. Top-level exact-origin/protected-app filtering does not imply worker/subresource or OS egress isolation. Fresh task profiles do not establish reusable login storage, account/OAuth behavior or user-profile automation. Arbitrary Playwright source execution remains explicitly unavailable; no Docker requirement or unrestricted fallback was introduced. Default/release activation, installed driver publication and the complete dependency composition remain coordinator review gates.
