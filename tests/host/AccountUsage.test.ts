import { describe, expect, test } from "bun:test";
import { AccountUsageState, deepSeekBalances, openRouterBalance } from "@agent-harness/host/methods/AccountUsage";
import { deferred } from "@agent-harness/core";
import { UsageAccountId } from "@agent-harness/protocol";
import { parseClaudeAccountUsage, parseCodexAccountUsage, readClaudeAccountUsage, probeCodexQuota } from "@agent-harness/harnesses";

describe("account usage snapshots", () => {
  test.each([
    ["all currencies", { balance_infos: [{ currency: "USD", total_balance: "76.44" }, { currency: "CNY", total_balance: "12.30" }] }, ["76.44", "12.30"]],
    ["zero is a balance", { balance_infos: [{ currency: "USD", total_balance: "0.00" }] }, ["0.00"]],
  ])("DeepSeek: %s", (_name, value, amounts) => expect(deepSeekBalances(value).map(row => row.remaining)).toEqual(amounts));
  test("missing balance is unavailable rather than a zero", () => expect(() => deepSeekBalances({})).toThrow());
  test.each([
    ["account", { data: { total_credits: 100, total_usage: 25.5 } }, { data: { usage: 4 } }, "74.5", "Account balance"],
    ["restricted key", null, { data: { limit_remaining: 8, usage: 2 } }, "8", "Key allowance remaining"],
  ])("OpenRouter %s scope", (_name, credits, key, amount, label) => expect(openRouterBalance(credits, key).balances[0]).toEqual({ currency: "USD", remaining: amount, label }));
  test("an unlimited key with no credit permission reports spend without fabricating a balance", () => expect(openRouterBalance(null, { data: { limit_remaining: null, usage: 2 } })).toMatchObject({ balances: [], spent: "2" }));
  test("Codex reads both reported windows and excludes identity", () => {
    expect(parseCodexAccountUsage({ rateLimits: { planType: "pro", email: "private", primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: null } } })).toEqual({ plan: "pro", windows: [{ label: "5h", usedPercent: 12, resetsAt: "2027-01-15T08:00:00.000Z" }, { label: "7d", usedPercent: 3, resetsAt: null }] });
  });
  test.each([
    { codex: {}, expected: 12 },
    { codex: { primary: { usedPercent: -1 } }, expected: 12 },
    { codex: { primary: { usedPercent: 0 } }, expected: 0 },
  ])("Codex map uses legacy only if its windows are unusable: %j", ({ codex, expected }) => {
    const usage = parseCodexAccountUsage({ rateLimitsByLimitId: { codex }, rateLimits: { primary: { usedPercent: 12 } } });
    expect(usage.windows[0]?.usedPercent).toBe(expected);
  });
  test.each([{}, { rateLimits: { primary: { usedPercent: -1 } } }, { rateLimits: { primary: { usedPercent: "0" } } }, { rateLimits: { limitId: "another-quota", primary: { usedPercent: 40 } } }])("unknown Codex data is not zero usage: %j", value => expect(parseCodexAccountUsage(value).windows).toEqual([]));
  test("cache joins concurrent reads, expires, and explicit refresh retries failures without exposing keys", async () => {
    let time = 0, calls = 0;
    const state = new AccountUsageState({ env: { DEEPSEEK_API_KEY: "private-key" }, now: () => time, codex: async () => null, antigravity: async () => null, claude: async () => null, fetch: async (_url, init) => { calls++; expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer private-key"); throw new Error("private-key"); } });
    const first = state.read();
    const [snapshot] = await Promise.all([first, state.read()]);
    expect(JSON.stringify(snapshot)).not.toContain("private-key");
    expect(snapshot.accounts.find(row => row.id === "deepseek")?.state).toBe("unavailable");
    await state.read(); expect(calls).toBe(1);
    await state.read(true); expect(calls).toBe(2);
    time = 60_001; await state.read(); expect(calls).toBe(3);
  });
  test.each([
    ["deepseek", "https://api.deepseek.com", "secret:env:ALTERNATE", "balance"],
    ["openrouter", "https://openrouter.ai/api/v1", "secret:db:router", "balance"],
    ["deepseek", "https://api.deepseek.com", "secret:env:MISSING", "unavailable"],
    ["deepseek", "https://api.deepseek.com", "", "unavailable"],
    ["deepseek", "https://api.deepseek.com.example.org", "secret:env:OTHER", "unavailable"],
  ] as const)("catalogue account %s at %s with %s", async (id, base, credentialRef, expected) => {
    const calls: string[] = [];
    const state = new AccountUsageState({
      providers: () => [{ id, enabled: true, connection: { base_url: base }, credentialRef }],
      resolveSecret: async ref => {
        if (ref !== credentialRef || ref.endsWith("MISSING")) throw new Error("private diagnostic");
        return "fixture";
      },
      codex: async () => null, antigravity: async () => null, claude: async () => null,
      fetch: async (_url, init) => {
        calls.push(new Headers(init?.headers).get("Authorization") ?? "");
        return Response.json({ balance_infos: [{ currency: "USD", total_balance: 1 }], data: { usage: 1 } });
      },
    });
    const snapshot = await state.read();
    expect(snapshot.accounts.find(row => row.id === id)?.state).toBe(expected);
    expect(calls).toEqual(expected === "unavailable" ? [] : Array(id === "deepseek" ? 1 : 2).fill("Bearer fixture"));
    expect(JSON.stringify(snapshot)).not.toMatch(/fixture|private diagnostic/);
  });
  const runtime = { command: ["codex"], env: { CODEX_HOME: "profile" } };
  const usage = (usedPercent: number) => ({ plan: "pro", windows: [{ label: "7d", usedPercent, resetsAt: null }] });
  const codexOf = (snapshot: Awaited<ReturnType<AccountUsageState["read"]>>) => snapshot.accounts.find(row => row.id === UsageAccountId.Codex);
  const codexState = (codex: typeof probeCodexQuota, codexChanged?: () => void) => new AccountUsageState({
    env: {}, codex, codexRuntime: runtime, antigravity: async () => null, claude: async () => null,
    ...(codexChanged === undefined ? {} : { codexChanged }),
  });

  test.each([false, true])("a live Codex reading wins over a delayed probe (fails=%s)", async fails => {
    const delayed = deferred<Awaited<ReturnType<typeof probeCodexQuota>>>();
    let reads = 0, changes = 0;
    const state = codexState(() => ++reads === 1 ? delayed.promise : Promise.resolve({ account: "account-a", usage: usage(45) }), () => { changes++; });
    const report = state.codex.observe(runtime, "account-a")!;
    const loading = state.read();
    report(usage(42));
    expect(codexOf(await loading)).toMatchObject({ windows: usage(42).windows });
    if (fails) delayed.reject(new Error("offline"));
    else delayed.resolve({ account: "account-a", usage: usage(12) });
    await delayed.promise.catch(() => undefined);
    expect(codexOf(await state.read())).toMatchObject({ windows: usage(42).windows });
    expect(changes).toBe(1);
    expect(reads).toBe(1);
    expect(codexOf(await state.read(true))).toMatchObject({ windows: usage(45).windows });
  });

  test("a failed refresh retains the original check time until the account changes", async () => {
    let identity = "account-a";
    const state = codexState(async () => ({ account: identity, usage: null }));
    state.codex.observe(runtime, identity)!(usage(42));
    const first = codexOf(await state.read());
    expect(codexOf(await state.read(true))).toMatchObject({ state: "limits", checkedAt: first?.checkedAt, windows: usage(42).windows, stale: true });
    identity = "account-b";
    expect(codexOf(await state.read(true))).toMatchObject({ state: "unavailable" });
  });

  test("other runtimes and superseded account connections cannot supply the visible quota", async () => {
    const state = codexState(async () => null);
    const old = state.codex.observe(runtime, "account-a")!;
    state.codex.observe(runtime, "account-b")!(usage(30));
    old(usage(42));
    expect(state.codex.observe({ ...runtime, env: { CODEX_HOME: "other-profile" } }, "account-a")).toBeUndefined();
    expect(state.codex.observe({ ...runtime, command: ["other-codex"] }, "account-a")).toBeUndefined();
    expect(codexOf(await state.read())).toMatchObject({ windows: usage(30).windows });
  });

  test("one denied provider does not hide another provider's balance", async () => {
    const state = new AccountUsageState({ env: { DEEPSEEK_API_KEY: "d", OPENROUTER_API_KEY: "o" }, codex: async () => null, antigravity: async () => null, claude: async () => null, fetch: async url => new Response(JSON.stringify(String(url).includes("deepseek") ? { balance_infos: [{ currency: "USD", total_balance: "76.44" }] } : {}), { status: String(url).includes("deepseek") ? 200 : 401 }) });
    const result = await state.read();
    expect(result.accounts.find(row => row.id === "deepseek")?.state).toBe("balance");
    expect(result.accounts.find(row => row.id === "openrouter")?.state).toBe("unavailable");
  });
  test("Antigravity reports quota windows as limits", async () => {
    const state = new AccountUsageState({
      env: {},
      codex: async () => null,
      claude: async () => null,
      antigravity: async () => ({ plan: null, windows: [{ label: "Gemini 7d", usedPercent: 18, resetsAt: "2026-12-23T22:54:24.000Z" }] }),
    });
    const result = await state.read();
    expect(result.accounts.find(row => row.id === "antigravity")).toMatchObject({
      state: "limits",
      windows: [{ label: "Gemini 7d", usedPercent: 18, resetsAt: "2026-12-23T22:54:24.000Z" }],
    });
  });
  test("Claude Code reports usage windows from the CLI login", async () => {
    const state = new AccountUsageState({ env: {}, codex: async () => null, antigravity: async () => null, claude: async () => ({ plan: "max", windows: [{ label: "5h", usedPercent: 40, resetsAt: null }] }) });
    expect((await state.read()).accounts.find(row => row.id === "claude_code")).toMatchObject({ state: "limits", windows: [{ label: "5h", usedPercent: 40 }] });
  });
  test("Claude usage parses windows, ignores bad values, and signed-out is null", async () => {
    expect(parseClaudeAccountUsage({ five_hour: { utilization: 12.5, resets_at: "2026-12-21T18:00:00Z" }, seven_day: { utilization: -1 }, seven_day_opus: null }, "pro")).toEqual({ plan: "pro", windows: [{ label: "5h", usedPercent: 12.5, resetsAt: "2026-12-21T18:00:00.000Z" }] });
    expect(await readClaudeAccountUsage({ credentialsPath: "does-not-exist.json" })).toBeNull();
  });
  const dollars = (amount_minor: number) => ({ amount_minor, currency: "USD", exponent: 2 });
  test.each([
    { name: "within the limit", enabled: true, used: 376031, expected: [{ label: "Monthly spend $3,760.31 of $5,000.00", usedPercent: 75, resetsAt: null }] },
    { name: "over the limit", enabled: true, used: 600000, expected: [{ label: "Monthly spend $6,000.00 of $5,000.00", usedPercent: 100, resetsAt: null }] },
    { name: "disabled", enabled: false, used: 376031, expected: [] },
  ])("Claude usage reads a spend limit $name", ({ enabled, used, expected }) => {
    expect(parseClaudeAccountUsage({ five_hour: null, limits: [], spend: { enabled, used: dollars(used), limit: dollars(500000) } }).windows).toEqual(expected);
  });
});
