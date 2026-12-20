import { describe, expect, test } from "bun:test";

import {
  ANTIGRAVITY_DIALECT,
  ANTIGRAVITY_RUNTIME_BUILD_ENV,
  AcpHarness,
  antigravityBuildRuntime,
  captureAntigravityRuntime,
  parseAntigravityAccountUsage,
  parseAntigravityModels,
} from "@agent-harness/harnesses";

const withoutLimits = (models: ReturnType<typeof parseAntigravityModels>) => models.map(({ limits: _limits, ...row }) => row);

describe("parseAntigravityModels", () => {
  test("groups effort variants under model families and preserves non-effort models", () => {
    const models = parseAntigravityModels({
      sessionId: "s-1",
      models: {
        currentModelId: "gemini-4-neon-high",
        availableModels: [
          { modelId: "gemini-4-neon-low", name: "Gemini Neon (Low)" },
          { modelId: "gemini-4-neon-medium", name: "Gemini Neon (Medium)" },
          { modelId: "gemini-4-neon-high", name: "Gemini Neon (High)" },
          { modelId: "gemini-4-neon-xhigh", name: "Gemini Neon (XHigh)" },
          { modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
          { modelId: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
          { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
        ],
      },
      configOptions: [
        {
          id: "model",
          category: "model",
          currentValue: "gemini-4-neon",
          options: [
            { value: "gemini-4-neon", name: "Gemini Neon" },
            { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
            { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
          ],
        },
        {
          id: "thought_level",
          category: "thought_level",
          currentValue: "high",
          options: [
            { value: "low", name: "Low" },
            { value: "medium", name: "Medium" },
            { value: "high", name: "High" },
            { value: "xhigh", name: "Extra" },
          ],
        },
      ],
    });

    expect(withoutLimits(models)).toEqual([
      {
        id: "gemini-4-neon",
        name: "Gemini Neon",
        default: true,
        reasoning: { supportedEfforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high" },
      },
      {
        id: "gemini-pro-orchestrator-neon",
        name: "Orchestrator (Neon)",
        default: false,
      },
      {
        id: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        default: false,
        reasoning: { supportedEfforts: ["low", "high"], defaultEffort: "high" },
      },
    ]);
    expect(models.map((model) => [model.id, model.limits?.contextTokens?.value, model.limits?.maxOutputTokens?.value])).toEqual([
      ["gemini-4-neon", 1048576, 65536],
      ["gemini-pro-orchestrator-neon", 1048576, 65536],
      ["claude-opus-5-5", 1000000, 128000],
    ]);
    expect(models[0]?.limits?.contextTokens?.source).toMatchObject({ kind: "acp", field: "max_context_tokens", modelId: "gemini-4-neon", scope: "installed_model" });
  });

  test("falls back to availableModels when configOptions is absent", () => {
    const models = parseAntigravityModels({
      models: {
        currentModelId: "gemini-4-neon-high",
        availableModels: [
          { modelId: "gemini-4-neon-high", name: "Gemini Neon (High)" },
          { modelId: "gemini-4-carbon-low", name: "Gemini Carbon (Low)" },
        ],
      },
    });
    expect(withoutLimits(models)).toEqual([
      { id: "gemini-4-neon-high", name: "Gemini Neon (High)", default: true },
      { id: "gemini-4-carbon-low", name: "Gemini Carbon (Low)", default: false },
    ]);
    expect(models.map((model) => [model.id, model.limits?.contextTokens?.value, model.limits?.maxOutputTokens?.value])).toEqual([
      ["gemini-4-neon-high", 1048576, 65536],
      ["gemini-4-carbon-low", 1048576, 32768],
    ]);
  });
});

describe("antigravityRuntime", () => {
  test("captures non-secret environment references and prepends ~/.gemini/bin to PATH", () => {
    const runtime = captureAntigravityRuntime({
      HOME: "/home/alice",
      USERPROFILE: "/home/alice",
      GEMINI_API_KEY: "secret-should-not-pass",
      OPENAI_API_KEY: "secret-should-not-pass",
    });
    expect(runtime.env.GEMINI_API_KEY).toBeUndefined();
    expect(runtime.env.OPENAI_API_KEY).toBeUndefined();
    expect(runtime.env.PATH).toContain(".gemini");
  });

  test("antigravityBuildRuntime rejects invalid serialized references", () => {
    expect(() =>
      antigravityBuildRuntime({ [ANTIGRAVITY_RUNTIME_BUILD_ENV]: JSON.stringify({ command: ["agy"], env: { GEMINI_API_KEY: "nope" } }) }),
    ).toThrow("Invalid Antigravity runtime references");
  });
});

describe("AcpHarness nativeModel textSettings", () => {
  test("accepts native model ids without gateway catalogue lookup", async () => {
    const harness = new AcpHarness({ dialect: ANTIGRAVITY_DIALECT, cwd: ".", nativeModel: true, model: "gemini-4-neon" });
    const resolved = await harness.textSettings("gemini-4-neon", { reasoning: "high" });
    expect(resolved).toMatchObject({ modelId: "gemini-4-neon", maxOutputTokens: 8192 });
  });
});

describe("parseAntigravityAccountUsage", () => {
  test("maps Antigravity quota groups and buckets to rolling windows", () => {
    const parsed = parseAntigravityAccountUsage({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.82, reset_time: "2026-12-23T22:54:24Z" },
                { id: "gemini-5h", window: "5h", remaining_fraction: 0.35, reset_time: "2026-12-19T03:20:37Z" },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                { id: "3p-weekly", window: "weekly", remaining_fraction: 1 },
              ],
            },
          ],
        },
      },
    });
    expect(parsed).toEqual({
      plan: null,
      windows: [
        { label: "Gemini 7d", usedPercent: 18, resetsAt: "2026-12-23T22:54:24.000Z" },
        { label: "Gemini 5h", usedPercent: 65, resetsAt: "2026-12-19T03:20:37.000Z" },
        { label: "Claude/GPT 7d", usedPercent: 0, resetsAt: null },
      ],
    });
    expect(parseAntigravityAccountUsage({})).toBeNull();
  });
});
