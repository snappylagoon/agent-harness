import { describe, expect, test } from "bun:test";
import { createLocalization } from "@agent-harness/i18n";
import { DictationErrorReason as R } from "@agent-harness/app/features/dictation/DictationState";
import { dictationErrorText } from "@agent-harness/app/features/dictation/Messages";

const { t } = createLocalization();

describe("the engine failure text", () => {
  test.each<{ name: string; reason: R; detail: string | null; has: string[]; lacks: string[] }>([
    { name: "with the engine's cause: names it and where the log is", reason: R.EngineStopped, detail: "dll load failed", has: ["(dll load failed)", "speech/host.log", "Settings > Voice"], lacks: [] },
    { name: "without a cause: the plain sentence", reason: R.EngineStopped, detail: null, has: ["The speech engine stopped. Try again"], lacks: ["host.log"] },
    { name: "another reason ignores a cause", reason: R.ModelMissing, detail: "dll load failed", has: ["not downloaded"], lacks: ["dll load failed"] },
  ])("$name", ({ reason, detail, has, lacks }) => {
    const text = dictationErrorText(t, reason, "windows", detail);
    for (const part of has) expect(text).toContain(part);
    for (const part of lacks) expect(text).not.toContain(part);
  });
});
