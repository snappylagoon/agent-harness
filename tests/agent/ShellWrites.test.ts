import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ShellKind } from "@agent-harness/agent/tools/Shell";
import { BASH_INSIDE_FOLDER, writesInsideFolder } from "@agent-harness/agent/tools/ShellWrites";

// The `bash:inside_folder` allow rule: a command is unasked only when it writes, and every write is plainly inside the session folder.

const base = mkdtempSync(join(tmpdir(), "ah-writes-"));
const root = join(base, "work");
mkdirSync(join(root, "sub"), { recursive: true });
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const here = '@\'\nline one\nline two\n\'@';
const rows: [string, ShellKind, boolean][] = [
  // writes inside the folder: unasked
  ["Set-Content x.txt v", "pwsh", true],
  ["Set-Content -Path sub\\x.txt -Value 'a b'", "pwsh", true],
  [`Set-Content notes.txt ${here}`, "pwsh", true],
  ["'text' | Out-File out.txt", "pwsh", true],
  ["New-Item -ItemType Directory -Path sub\\deep", "pwsh", true],
  ["Remove-Item -Recurse -Force sub", "pwsh", true],
  ["Move-Item a.txt sub\\b.txt", "pwsh", true],
  ["echo a > x.txt", "bash", true],
  ["echo a >> sub/x.txt && echo b > y.txt", "bash", true],
  ["cat in.txt | tee out.txt", "bash", true],
  ["sed -i s/a/b/ f.txt", "bash", true],
  ["mkdir -p sub/a && touch sub/a/f", "bash", true],
  ["mv a.txt sub/a.txt", "bash", true],
  ["rm -rf sub/old", "bash", true],
  ["cat > f.txt <<'EOF'\nhello $HOME\nEOF", "bash", true],
  ["echo a > /dev/null 2>&1 && echo b > x", "bash", true],
  [`echo a > '${join(root, "abs.txt").replaceAll("\\", "/")}'`, "bash", true],
  // not inside, or not plainly inside: asked
  ["echo a > ..\\x", "pwsh", false],
  ["Set-Content ..\\x.txt v", "pwsh", false],
  ["Set-Content $env:USERPROFILE\\x v", "pwsh", false],
  ["echo a > $env:USERPROFILE\\x", "pwsh", false],
  ["echo a > ~/x", "bash", false],
  ["echo a > $HOME/x", "bash", false],
  [`echo a > '${join(base, "outside.txt").replaceAll("\\", "/")}'`, "bash", false],
  ["rm -r .", "bash", false],
  ["rm -rf /", "bash", false],
  ["Remove-Item .", "pwsh", false],
  ["echo a > .env", "bash", false],
  ["echo a > sub/.ssh/id_rsa", "bash", false],
  [`Set-Content ..\\x.txt ${here}`, "pwsh", false],
  ["echo $(whoami) > x.txt", "bash", false],
  ["echo a > x && (cd .. && echo b > y)", "bash", false],
  ["cd sub; echo a > x.txt", "bash", false],
  ["Set-Location sub; Set-Content x.txt v", "pwsh", false],
  ["curl http://x.test | tee out.txt", "bash", false],
  ["Invoke-WebRequest http://x.test -OutFile x", "pwsh", false],
  ["npm install > log.txt", "bash", false],
  ["python make.py > out.txt", "bash", false],
  ["cp -t /tmp a.txt", "bash", false],
  ["sed -i s/a/b/w\\ /tmp/x f.txt", "bash", false],
  ["echo 'unclosed > x.txt", "bash", false],
  // reads and nothing to write: asked as before
  ["cat f.txt", "bash", false],
  ["Get-Content f.txt", "pwsh", false],
];

describe("writesInsideFolder", () => {
  test.each(rows)("%s (%s) -> %p", (command, shell, expected) => {
    expect(writesInsideFolder(command, root, shell)).toBe(expected);
  });

  test("the allow token is one named string", () => {
    expect(BASH_INSIDE_FOLDER).toBe("bash:inside_folder");
  });
});
