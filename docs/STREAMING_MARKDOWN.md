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

Fenced code uses a lazy, read-only CodeMirror 6 editor with line numbers, fold
arrows and Collapse all / Expand all controls. The `codemirror-theme-ayu` package
supplies Ayu Light and Ayu Dark; the editor follows the app's resolved theme class.
The CodeMirror language-data registry matches names, aliases, extensions and
filenames, then dynamically imports only the detected grammar. It includes C#
(`csharp`, `c#`, `cs`), shell, PowerShell and other registry languages; explicit
`text` and unknown labels remain plain text. The registry caches grammar loads.
There is no runtime package installation or source-language guessing for text fences. A loading or failed
editor retains a readable code fallback; Retry editor retries a failed import.
Streaming edits replace only the changed suffix, preserving folds in the unchanged
prefix. Older grammar loads are ignored and editor/theme observers are destroyed
on unmount. Long minified lines retain the existing viewer parsing guard.

`@streamdown/math` renders display math with KaTeX and `@streamdown/mermaid`
renders diagrams. Mermaid runs in strict security mode with HTML labels disabled.
KaTeX retains its default untrusted-input policy.

Code fences, tables, Mermaid diagrams and display math have a sticky type header
and a copy button (`RichBlock.tsx`). Ordinary paragraphs, lists, quotes, headings
and inline code/math have no header. Text headers use an opaque surface; code headers and bodies share
`--code-block-background` (Ayu light/dark) and a 1px `--border` outline. Other
text headers use `--muted`;
table headers stay transparent. The header's local geometry has three positions:
flow, sticky and end. A `--border` divider appears only while sticky and disappears
when the block's bottom reaches the header.
Header padding is configurable per container: `--rich-block-header-padding-x`
(12px), `--rich-block-header-padding-y` (8px) and
`--rich-block-header-sticky-padding` (16px extra above pinned header controls).
The latter places controls below the transcript feather. Rounded clipping keeps the header
inside the block's bottom corners without introducing a scroll ancestor. Scroll,
resize and folding recompute the position through one pure function; listeners,
observers and pending animation frames are cleaned up on unmount.

Copy uses the shared `useCopied` helper for feedback, clipboard errors and timer
cleanup. It copies raw code/Mermaid/TeX source (including folded lines) and
serializes tables as Markdown using Streamdown's table helper.

In a fresh or existing chat, `/test-chat-messages` displays removable local test messages.
The samples cover ordinary Markdown, code languages, foldable/long code, aligned
and long tables, Mermaid flowcharts/sequence diagrams and inline/display math.
They use the real Markdown renderer and are never sent to a model or stored as
conversation messages. The composer uses the same `commands.run` path as other slash commands. The server
resolves the client action without a session; `turns.start` is never called.
Invalid arguments keep the draft, and staged files must be removed before running
a command. Repeating the command shows the same preview instead of
creating duplicates; Remove test messages clears it.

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
