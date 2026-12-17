import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ICON_ALIASES } from "../../scripts/ai-icons/Aliases";
import { MODELS_DEV_API, MODELS_DEV_LOGO, OPENROUTER_BRAND, OPENROUTER_MODELS, OPENROUTER_PROVIDERS, UNKNOWN_ID, checkSvg, isMonochrome, openRouterSlugs, slugKey, syncIcons, verifyManifest } from "../../scripts/ai-icons/Lib";
import type { Get, IconManifest, Reply } from "../../scripts/ai-icons/Lib";
import { checkFolder, writeFolder } from "../../scripts/SyncAiIcons";

// The icon sync, offline: SVG validation, the monochrome flag, the default icon of models.dev, aliases, and the drift check. No test touches the network.

const enc = (text: string) => new TextEncoder().encode(text);
const BLACK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0h1v1z"/></svg>`;
const COLOUR = `<svg xmlns="http://www.w3.org/2000/svg"><path fill="#ff0000" d="M0 0h1v1z"/></svg>`;
const DEFAULT = `<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>`;

describe("checkSvg", () => {
  test.each<[string, string, string | null]>([
    ["a plain svg", BLACK, null],
    ["an xml prolog", `<?xml version="1.0"?>\n${BLACK}`, null],
    ["a data href", `<svg><image href="data:image/png;base64,AAAA"/></svg>`, null],
    ["an html error page", "<!DOCTYPE html><html><body>404</body></html>", "not an svg"],
    ["empty", "", "empty"],
    ["a script", `<svg><script>alert(1)</script></svg>`, "script element"],
    ["an event attribute", `<svg onload="x()"><path/></svg>`, "event attribute"],
    ["an external href", `<svg><image href="https://a.example/x.png"/></svg>`, "external href"],
    ["an external xlink href", `<svg><use xlink:href="//a.example/x.svg#a"/></svg>`, "external href"],
    ["an external url()", `<svg><path style="fill:url(http://a.example/x)"/></svg>`, "external url()"],
    ["a foreignObject", `<svg><foreignObject/></svg>`, "foreignObject element"],
    ["too large", `<svg>${" ".repeat(64 * 1024)}</svg>`, "too large"],
  ])("%s", (_name, text, why) => {
    const result = checkSvg(enc(text));
    expect(result.ok ? null : result.why).toBe(why);
  });
});

describe("isMonochrome", () => {
  test.each<[string, string, boolean]>([
    ["no colour", BLACK, true],
    ["currentColor", `<svg><path fill="currentColor"/></svg>`, true],
    ["black in a style", `<svg><path style="fill:#000000"/></svg>`, true],
    ["near black", `<svg><path fill="#111"/><path fill="rgb(10, 10, 10)"/></svg>`, true],
    ["a colour", COLOUR, false],
    ["dark grey", `<svg><path fill="#808080"/></svg>`, false],
    ["white", `<svg><path fill="#fff"/></svg>`, false],
    ["a gradient", `<svg><defs><linearGradient id="a"/></defs><path fill="url(#a)"/></svg>`, false],
    ["a colour in a style element", `<svg><style>.a{fill:red}</style><path class="a"/></svg>`, false],
  ])("%s", (_name, svg, mono) => {
    expect(isMonochrome(svg)).toBe(mono);
  });
});

describe("slugs and aliases", () => {
  test.each([["~openai", "openai"], ["X-AI", "x-ai"], ["anthropic", "anthropic"]])("slugKey %s", (slug, key) => {
    expect(slugKey(slug)).toBe(key);
  });

  test("labs come from model ids and providers from slugs, once each, without the tilde", () => {
    const slugs = openRouterSlugs({ data: [{ id: "~openai/gpt" }, { id: "openai/gpt-6" }, { id: "x-ai/grok" }] }, { data: [{ slug: "openai" }, { slug: "novita" }] });
    expect(slugs).toEqual(["novita", "openai", "x-ai"]);
  });

  test("the shipped alias table has no row that points at itself or at a tilde", () => {
    for (const [slug, target] of Object.entries(ICON_ALIASES)) {
      expect(slug).not.toBe(target);
      expect(target.startsWith("~")).toBe(false);
    }
  });
});

const reply = (text: string, type = "image/svg+xml"): Reply => ({ status: 200, type, bytes: enc(text) });
const json = (value: unknown): Reply => reply(JSON.stringify(value), "application/json");
const notFound: Reply = { status: 404, type: "text/html", bytes: enc("<html>") };

/** models.dev knows `anthropic` and `xai` and `nogo` (default icon); OpenRouter has brands for `qwen` and `bytedance` and a mono for `qwen`. */
function fakeGet(overrides: Record<string, Reply> = {}): Get {
  const table: Record<string, Reply> = {
    [MODELS_DEV_API]: json({ anthropic: {}, xai: {}, nogo: {}, sakana: {} }),
    [MODELS_DEV_LOGO(UNKNOWN_ID)]: reply(DEFAULT),
    [MODELS_DEV_LOGO("anthropic")]: reply(BLACK),
    [MODELS_DEV_LOGO("xai")]: reply(COLOUR),
    [MODELS_DEV_LOGO("nogo")]: reply(DEFAULT),
    [MODELS_DEV_LOGO("sakana")]: reply(DEFAULT),
    [OPENROUTER_MODELS]: json({ data: [{ id: "~anthropic/claude" }, { id: "x-ai/grok" }, { id: "qwen/qwen3" }, { id: "bytedance-seed/seed" }, { id: "sao10k/x" }] }),
    [OPENROUTER_PROVIDERS]: json({ data: [{ slug: "sakana" }] }),
    [OPENROUTER_BRAND("qwen")]: reply(COLOUR),
    [OPENROUTER_BRAND("qwen-mono")]: reply(BLACK),
    [OPENROUTER_BRAND("bytedance")]: reply(BLACK),
    [OPENROUTER_BRAND("sakana")]: reply(COLOUR),
    ...overrides,
  };
  return async (url) => table[url] ?? notFound;
}
const run = (get: Get, aliases: Record<string, string> = { "x-ai": "xai", "bytedance-seed": "bytedance", "meta-llama": "meta" }) => syncIcons({ get, aliases, log: () => {}, concurrency: 2, every: 100 });

describe("syncIcons", () => {
  test("an icon equal to the default of models.dev is dropped and listed as missing", async () => {
    const { manifest } = await run(fakeGet());
    expect(manifest.icons["nogo"]).toBeUndefined();
    expect(manifest.missing).toContain("nogo");
  });

  test("an id with no models.dev icon takes the OpenRouter brand", async () => {
    const { manifest } = await run(fakeGet());
    expect(manifest.icons["sakana"]).toMatchObject({ source: "openrouter", sourceId: "sakana", file: "sakana.svg" });
    expect(manifest.missing).not.toContain("sakana");
  });

  test("an alias is kept when its target has an icon, from either site", async () => {
    const { manifest } = await run(fakeGet());
    expect(manifest.aliases).toEqual({ "bytedance-seed": "bytedance", "x-ai": "xai" });
    expect(manifest.icons["bytedance"]?.source).toBe("openrouter");
  });

  test("an alias whose target has no icon is left out and listed as missing", async () => {
    const { manifest } = await run(fakeGet());
    expect(manifest.aliases["meta-llama"]).toBeUndefined();
    expect(manifest.missing).toContain("meta-llama");
  });

  test("a lab with no icon anywhere is missing; a tilde lab is not a second entry", async () => {
    const { manifest } = await run(fakeGet());
    expect(manifest.missing).toContain("sao10k");
    expect(Object.keys(manifest.icons).some((key) => key.startsWith("~"))).toBe(false);
  });

  test("a mono variant is stored beside its icon only when it exists", async () => {
    const { manifest, files } = await run(fakeGet());
    expect(manifest.icons["qwen"]?.mono).toBe("qwen.mono.svg");
    expect(files.has("qwen.mono.svg")).toBe(true);
    expect(manifest.icons["xai"]?.mono).toBeUndefined();
  });

  test("the monochrome flag is set for black icons only", async () => {
    const { manifest } = await run(fakeGet());
    expect(manifest.icons["anthropic"]?.monochrome).toBe(true);
    expect(manifest.icons["xai"]?.monochrome).toBeUndefined();
  });

  test.each<[string, Reply]>([
    ["an html page with status 200", reply("<html><body>x</body></html>", "text/html")],
    ["an svg with a script", reply(`<svg><script>x</script></svg>`)],
    ["an svg served as html", reply(COLOUR, "text/html")],
  ])("an OpenRouter brand that is %s is a miss", async (_name, bad) => {
    const { manifest } = await run(fakeGet({ [OPENROUTER_BRAND("qwen")]: bad }));
    expect(manifest.icons["qwen"]).toBeUndefined();
    expect(manifest.missing).toContain("qwen");
  });

  test("the manifest has sorted keys", async () => {
    const { manifest } = await run(fakeGet());
    const keys = Object.keys(manifest.icons);
    expect(keys).toEqual([...keys].sort());
  });
});

describe("--check", () => {
  const manifest: IconManifest = { icons: { a: { file: "a.svg", source: "models.dev", sourceId: "a", monochrome: true } }, aliases: { b: "a" }, missing: ["c"] };
  const bytes = (map: Record<string, string>) => new Map(Object.entries(map).map(([name, text]) => [name, enc(text)]));

  test.each<[string, IconManifest, Record<string, string>, string]>([
    ["a file is gone", manifest, {}, "file a.svg is missing"],
    ["a file is not listed", manifest, { "a.svg": BLACK, "z.svg": BLACK }, "z.svg: file is not in the manifest"],
    ["a file changed to a colour", manifest, { "a.svg": COLOUR }, "monochrome flag does not match"],
    ["a file became unsafe", manifest, { "a.svg": `<svg><script/></svg>` }, "not a safe svg"],
    ["an alias has no target", { ...manifest, aliases: { b: "zz" } }, { "a.svg": BLACK }, "target zz has no icon"],
    ["a missing id has an icon", { ...manifest, missing: ["a"] }, { "a.svg": BLACK }, "it has an icon"],
  ])("drift: %s", (_name, mani, files, text) => {
    expect(verifyManifest(mani, bytes(files)).join("\n")).toContain(text);
  });

  test("no drift", () => {
    expect(verifyManifest(manifest, bytes({ "a.svg": BLACK }))).toEqual([]);
  });

  test("a folder written by the sync passes, then fails once a file is edited", async () => {
    const dir = mkdtempSync(join(tmpdir(), "icons-"));
    try {
      const { manifest: written, files } = await run(fakeGet());
      writeFolder(dir, files, written);
      expect(checkFolder(dir)).toEqual([]);
      writeFileSync(join(dir, "xai.svg"), `<svg onload="x()"/>`);
      expect(checkFolder(dir).join("\n")).toContain("xai");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the icons committed in the app agree with their manifest", () => {
    expect(checkFolder(join(import.meta.dir, "../../apps", ["agent", "harness", "app"].join("-"), "src/assets/ai-icons"))).toEqual([]);
  });
});
