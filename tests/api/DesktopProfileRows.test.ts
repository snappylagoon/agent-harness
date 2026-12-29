import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { desktopRows, PROFILE_PLUGIN_DUPLICATE } from "@agent-harness/api/DesktopProfile";

const folders: string[] = [];
const resourcesWith = (plugins?: unknown[]) => {
  const dir = mkdtempSync(join(tmpdir(), "profile-rows-"));
  folders.push(dir);
  if (plugins) writeFileSync(join(dir, "profile_plugins.yaml"), JSON.stringify({ plugins }));
  return dir;
};
const data = resolve("work/profile-data");
const fake = { id: "fixture-plugin", module: "@local/fixture/Fake", options: {} };
afterEach(() => { for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test("without profile_plugins.yaml no local row is added and the result is stable", () => {
  const dir = resourcesWith();
  const rows = desktopRows(data, dir);
  expect(rows.some(row => String(row.module).startsWith("@local/"))).toBe(false);
  expect(desktopRows(data, dir)).toEqual(rows);
});
test("profile rows come after every shipped row", () => {
  const shipped = desktopRows(data, resourcesWith());
  const rows = desktopRows(data, resourcesWith([fake]));
  expect(rows.length).toBe(shipped.length + 1);
  expect(rows.findIndex(row => row.id === fake.id)).toBe(rows.length - 1);
});
test("a profile row with a shipped id is refused", () => {
  expect(() => desktopRows(data, resourcesWith([{ ...fake, id: "storage" }]))).toThrow(PROFILE_PLUGIN_DUPLICATE);
});
test("an experimental Pi harness gets native-session state under app data", () => {
  const rows = desktopRows(data, resourcesWith([{ id: "pi", module: "@agent-harness/plugin-harnesses/Pi", options: {} }]));
  expect(rows.find((row) => row.id === "pi")?.options).toEqual({ stateDir: join(data, "harness-sessions") });
});

test("${data} in a profile row option is the engine data folder", () => {
  const rows = desktopRows(data, resourcesWith([{ ...fake, options: { file: "${data}/gateway/token.json", nested: { list: ["${data}"] } } }]));
  expect(rows.at(-1)?.options).toEqual({ file: `${data}/gateway/token.json`, nested: { list: [data] } });
});
