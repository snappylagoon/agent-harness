# Streaming Markdown

The app renders formatted content with Streamdown 2.8.3 through
`apps/agent-harness-app/src/features/markdown/Markdown.tsx`. Edit that file's
`components` map to change Markdown appearance. It retains the existing Tailwind
classes and theme tokens for headings, paragraphs, lists, quotes, links and code.
No new theme tokens are required. Explicit margins prevent the library's outer
first/last-child resets from changing the existing spacing.

The shared renderer has two modes, derived from the existing turn state:

| Input | Rendering |
|---|---|
| `Markdown` with `streaming` | Streamdown repairs incomplete Markdown, such as unfinished emphasis, while the response grows |
| `Markdown` without `streaming` | Completed text is parsed literally, including unfinished Markdown syntax |

`features/chat/TurnMessages.tsx` marks the active streaming text. Other formatted
surfaces retain the completed-text default. The existing `splitBlocks` parser
keeps block boundaries stable and avoids splitting fences or cross-block link
definitions. Streamdown memoizes the blocks: a delta updates the open block,
rather than reparsing all finished blocks. Ending the stream permits one final
pass per block to turn incomplete-syntax repair off.

Streamdown's default remark plugins enable GitHub-flavored Markdown, including
tables. Tables use the app's shared Table components: headers, aligned cells,
row borders and horizontal overflow follow the existing styling and tokens.
Raw-HTML rehype plugins, library controls and the library's link confirmation
remain disabled. Raw HTML stays escaped text, images stay alt-text placeholders,
and links retain `safeLinkUrl`, the app's confirmation and the native opener.

Fenced code reuses `components/ui/hooks/use-highlighted-code.ts` and the app's
existing lazy Shiki highlighter. It uses the same GitHub light/dark syntax palette
while preserving the Markdown code surface: `--muted`, font,
padding and radius tokens. Finished lines are cached while code streams; a new
language or replaced content resets that cache, and stale language loads are
ignored. Unsupported or unspecified languages remain plain code. PowerShell
(`pwsh`, `ps1`) and Rust (`rs`) join the existing language/alias map. Inline code
keeps its existing appearance. `@streamdown/math` renders display math with KaTeX
and `@streamdown/mermaid` renders Mermaid diagrams (including flowcharts and
sequence diagrams). Mermaid runs in strict security mode with HTML labels disabled.
KaTeX retains its default untrusted-input policy.

Code fences, tables, Mermaid diagrams and display math have a sticky type header
and a copy button (`RichBlock.tsx`). Ordinary paragraphs, lists, quotes, headings
and inline code/math have no header. Code/math/diagram headers use `--muted`;
table headers are transparent. Headers sit outside horizontal scroll containers
so they stick to the transcript viewport. Copy uses the shared `useCopied` helper
for feedback, clipboard errors and timer cleanup. It copies raw code/Mermaid/TeX
source and serializes tables as Markdown using Streamdown's table helper.

`src/index.css` includes Streamdown's structural utilities with Tailwind's
`@source`; element styling remains in the custom components. The app directly
depends on Streamdown instead of react-markdown, with a pinned version in the
workspace lockfile and dependency inventory.

Verification covers partial and completed Markdown, malicious content in both
modes, native link confirmation, cross-block parsing and incremental rendering.
A built-app browser check on 2026-12-19 compared 15 rendered elements against the
previous classes in light and dark mode and with overridden `--muted` and
`--primary` tokens: typography, spacing, padding, radii and colors matched.
A subsequent check at 1024 × 768 rendered the three-display table and highlighted
TypeScript/PowerShell in actual messages. An 814px-wide table scrolled within its
661px container without document overflow. Light/dark palettes switched, and
overridden `--muted`, `--border` and `--radius` values changed the code/table
surfaces while retaining 8px code padding and 13px code text.

Upstream references: [components](https://streamdown.ai/docs/components),
[configuration](https://streamdown.ai/docs/configuration),
[migration](https://streamdown.ai/docs/migrate).
