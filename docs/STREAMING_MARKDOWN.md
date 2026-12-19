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

The integration deliberately keeps the existing CommonMark dialect and custom
elements. Default remark/rehype plugins, library controls and the library's link
confirmation are disabled. Raw HTML remains escaped text, images remain alt-text
placeholders, and links retain `safeLinkUrl`, the app's confirmation and the native
external opener. Code blocks keep the existing theme styling. Optional code,
math and diagram plugins are not installed.

`src/index.css` includes Streamdown's structural utilities with Tailwind's
`@source`; element styling remains in the custom components. The app directly
depends on Streamdown instead of react-markdown, with a pinned version in the
workspace lockfile and dependency inventory.

Verification covers partial and completed Markdown, malicious content in both
modes, native link confirmation, cross-block parsing and incremental rendering.
A built-app browser check on 2026-12-19 compared 15 rendered elements against the
previous classes in light and dark mode and with overridden `--muted` and
`--primary` tokens: typography, spacing, padding, radii and colors matched.

Upstream references: [components](https://streamdown.ai/docs/components),
[configuration](https://streamdown.ai/docs/configuration),
[migration](https://streamdown.ai/docs/migrate).
