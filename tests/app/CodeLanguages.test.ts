import { expect, test } from "bun:test";
import { codeLanguageDescription } from "@agent-harness/app/features/markdown/CodeLanguages";

test.each(["csharp", "C#", "cs", ".cs", "Example.cs", "CSHARP"])("detects C# from %s", (label) => {
  expect(codeLanguageDescription(label)?.name).toBe("C#");
});
test.each(["", "text", "plaintext", "unknown-language", "constructor", "__proto__"])("keeps %s plain", (label) => {
  expect(codeLanguageDescription(label)).toBeNull();
});
