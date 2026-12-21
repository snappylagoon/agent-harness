import { describe, expect, test } from "bun:test";
import { AccountUsageState, deepSeekBalances, openRouterBalance } from "@agent-harness/host/methods/AccountUsage";
import { parseClaudeAccountUsage, parseCodexAccountUsage, readClaudeAccountUsage } from "@agent-harness/harnesses";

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
  test.each([{}, { rateLimits: { primary: { usedPercent: -1 } } }, { rateLimits: { primary: { usedPercent: "0" } } }])("unknown Codex data is not zero usage: %j", value => expect(parseCodexAccountUsage(value).windows).toEqual([]));
  test("cache joins concurrent reads, expires, and explicit refresh retries failures without exposing keys", async () => {
    let time = 0, calls = 0;
    const state = new AccountUsageState({ env: { DEEPSEEK_API_KEY: "private-key" }, now: () => time, codex: async () => null, antigravity: async () => null, claude: async () => null, fetch: (async (_url, init) => { calls++; expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer private-key"); throw new Error("private-key"); }) as typeof fetch });
    const first = state.read();
    expect(state.read()).toBe(first);
    const snapshot = await first;
    expect(JSON.stringify(snapshot)).not.toContain("private-key");
    expect(snapshot.accounts.find(row => row.id === "deepseek")?.state).toBe("unavailable");
    await state.read(); expect(calls).toBe(1);
    await state.read(true); expect(calls).toBe(2);
    time = 60_001; await state.read(); expect(calls).toBe(3);
  });
  test("one denied provider does not hide another provider's balance", async () => {
    const state = new AccountUsageState({ env: { DEEPSEEK_API_KEY: "d", OPENROUTER_API_KEY: "o" }, codex: async () => null, antigravity: async () => null, claude: async () => null, fetch: (async url => new Response(JSON.stringify(String(url).includes("deepseek") ? { balance_infos: [{ currency: "USD", total_balance: "76.44" }] } : {}), { status: String(url).includes("deepseek") ? 200 : 401 })) as typeof fetch });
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
});
