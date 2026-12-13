# Porting conventions: atlas `agent-kit` (Python) to TypeScript (Bun)

Source: `C:\Users\U005345\Documents\GitHub\atlas-agentic-platform\agent-kit\src\agent_kit\` (read-only, never modify).
Target: `packages/*/src` in this repo (`docs/PACKAGES.md`). The layout mirrors the Python package, one TS file per Python module.

## Runtime and tooling

- Bun is the runtime, package manager and test runner (`bun add`, `bun test`, `bun run typecheck`).
- Tests use `bun:test`, live in `tests/<layer>/*.test.ts`, mirroring the Python tests where useful.
- `tsc --noEmit` must stay green. Do not use `any` unless crossing a vendor SDK boundary.

## Path mapping

| Python | TypeScript |
|---|---|
| `core/foo_bar.py` | `packages/core/src/FooBar.ts` (PascalCase file names) |
| `core/generation/call.py` | `packages/core/src/generation/Call.ts` |
| `core/generation/__init__.py` | `packages/core/src/generation/index.ts` (barrel, `export { X } from "./Y"`) |
| `core/_base.py` | `packages/core/src/Base.ts` |

Imports between modules use relative paths with no extension, e.g. `import { AiMessage } from "../Messages";`
(a sibling module not yet written by another agent is still imported by this mapping; do not stub it).

## Code style (repo rule: typescript-dev-guidelines)

Double quotes, semicolons, 2-space indent, `const` by default, `===` only, async/await (no `.then`), explicit return
types on functions, `T[]` / `readonly T[]` not `Array<T>`, arrow functions for anonymous functions, doc comments as
`/** ... */`, `//` comments on their own line, no `_` prefix on private members. `I` prefix for interfaces (use
`interface` for ports/protocols that classes implement; use `type` for value shapes). PascalCase for types, enums and
classes, camelCase for functions, fields and variables. Default export for single-export modules is preferred, but a
module that exports a type and its schema/helpers uses named exports.

## Translating Python idioms

- **Pydantic frozen models** become a zod schema plus an inferred type with the same name:
  `export const AiMessageSchema = z.object({...}).strict().readonly();` and
  `export type AiMessage = z.infer<typeof AiMessageSchema>;`. Cross-field invariants go in `.superRefine(...)` with the
  same error message text as the Python validator. Keep each type's "what it refuses" behaviour, it is the point of the
  package (see `core/CLAUDE.md` table in the Python tree).
- `tuple[X, ...]` fields become `readonly X[]`. Optional/`None` becomes `T | null` when Python distinguishes None as a
  value, `T | undefined` (optional prop) when it means "left out".
- Field and function names `snake_case` become `camelCase`. Class and type names are unchanged (`AiMessage`).
  Constants stay `SCREAMING_SNAKE_CASE`. Enum member names PascalCase, string values unchanged.
- `Enum` / `StrEnum` become a `const` object plus a union type, or a TS string-literal union when no behaviour is
  attached. Value-type "one instance per value" classes (e.g. `AiRole`) stay classes.
- `Protocol` / `ABC` become `interface IName` (I prefix).
- `async def` / `AsyncIterator` become `async` functions / `AsyncIterable` + `async function*`.
- `Decimal` is `string`-backed money in records unless arithmetic is needed; then use integer micro-units and say so in
  a comment. `datetime` becomes `Date` (always UTC). `bytes` becomes `Uint8Array`. `UUID` stays `string`.
- Python `Exception` subclasses become `class X extends Error` with the same `code`/fields.
- Wire formats (Bedrock Converse, Ollama, Anthropic) keep the vendor's own field names (camelCase for the AWS SDK
  JS client, snake_case for Ollama REST); only the internal types are renamed.
- `boto3` becomes `@aws-sdk/client-bedrock-runtime`; `httpx` becomes global `fetch`; `pydantic` becomes `zod`;
  `opentelemetry-api` becomes `@opentelemetry/api`; `jsonschema` becomes `ajv`; `sqlalchemy` becomes MikroORM over libSQL by default,
  with SQLite and PostgreSQL as opt-in packages (docs/STORAGE.md); `starlette`/`uvicorn` become `Bun.serve`; `mcp` becomes `@modelcontextprotocol/sdk`.
  Add a dependency with `bun add` only when your module needs it.
- Do not port Python-only plumbing (`__future__`, `TYPE_CHECKING` blocks, ruff config). Keep the docstrings' intent as
  short `/** */` comments, they carry the design rationale.

## Boundary rules (from the Python `CLAUDE.md`s) that still hold

- `src/index.ts` stays empty-ish: no top-level re-export of the database layer.
- `core` imports only downward: `media` < `messages` < `generation` < `models` < `bindings`, `client`, `execution`.
- `core` has no I/O except `bindings/` and a `Clock` port (`SystemClock` is the single place that reads time).

## Definition of done for a module

1. Faithful port of every public type, function and validation rule.
2. Compiles under `bun run typecheck` once its dependencies exist.
3. A Gherkin scenario for the behaviour (`tests/bdd/features`), and a unit test only where it is a crucial rule of core, generation, the agent or the agent in a session (docs/TESTING.md).

## Decisions made while porting `core` (wave 1) — follow them

- Value types: `<Type>Schema` (zod) + `type <Type>`. Put `.superRefine(...)` before `.readonly()`. Python `None` default is
  `.nullable().default(null)` (output `T | null`). Sparse "left out" settings use `undefined`/dropped nulls.
- Enum-like: `export const X = { Member: "value" } as const; export type X = (typeof X)[keyof typeof X]; XSchema`.
- Protocols are `IName` (`IAiBinding`, `IClock`, ...), no un-prefixed aliases (except `Clock`/`AiMemoryStore` in core).
- Methods/properties on pydantic models become standalone functions named `<typeCamel><Method>`, e.g.
  `aiMessageText(message)`, `aiContextSent(context)`. Constructors/isinstance helpers: `aiCallError(...)`, `isAiCallError(x)`.
- Errors that Python returns as values (`AiCallError`) are still returned values, checked with `isAiCallError`.
- Cancellation: `AbortSignal` passed as the last optional parameter; no task cancellation exists in JS.
- Context managers become callbacks (`span(name, attrs, async (current) => ...)`). `__aenter__/__aexit__` -> `await using` /
  `aclose()`. `contextvars` -> `AsyncLocalStorage`. Threads/queues are not ported: use async iteration.
- Core is importable from `packages/core/src/<Module>` and `packages/core/src/<package>/index.ts`; live smoke script: `examples/LiveOllama.ts`
  (local Ollama `ollama:qwen3.5:9b` works; there are no AWS credentials on this machine, so Bedrock is fake-tested only).
- Python modules' `__init__.py` re-export lists become `index.ts` barrels. Library names are in the table above.
- Tests: `tests/<layer>/<Prefix>*.test.ts`, `bun:test`, no network; shared helpers in `tests/<layer>/support.ts`-style files.
