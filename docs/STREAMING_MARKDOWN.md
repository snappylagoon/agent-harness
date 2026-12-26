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

The chat keeps text deltas grouped by their content block index. Chunks within
one block join as sent. Separate assistant text blocks render as paragraphs
during streaming and when read back from the transcript.

Streamdown's default remark plugins enable GitHub-flavored Markdown, including
tables. Tables use the app's shared Table components: headers, aligned cells,
row borders and horizontal overflow follow the existing styling and tokens.
Raw-HTML rehype plugins, library controls and the library's link confirmation
remain disabled. Raw HTML stays escaped text, images stay alt-text buttons until explicitly opened,
and web and mail links retain `safeLinkUrl`, the app's confirmation and the native opener.

Assistant transcript text also recognizes Markdown file destinations, including in
streamed and restored messages. Activating one opens the [workspace file viewer](FILES.md#viewing-a-granted-file-filesview)
with the turn and location carried by that link. File destinations never become browser `href` attributes.

Fenced code uses a lazy, read-only CodeMirror 6 editor with line numbers,
centered Lucide folding chevrons. Its header contains only Options and Copy icons;
the options menu holds Collapse all and Expand all. The `codemirror-theme-ayu` package
supplies Ayu Light and Ayu Dark; the editor follows the app's resolved theme class.
The CodeMirror language-data registry matches names, aliases, extensions and
filenames, then dynamically imports only the detected grammar. It includes C#
(`csharp`, `c#`, `cs`), shell, PowerShell and other registry languages; explicit
`text` and unknown labels remain plain text. The registry caches grammar loads.
Legacy stream grammars such as C# have token-aware bracket folding in addition
to highlighting; closing braces arriving during streaming make folds available.
Braces in strings and comments do not create folds. Native grammars retain their
own structural folding. There is no runtime package installation or source-language guessing for text fences. A loading or failed
editor retains a readable code fallback; Retry editor retries a failed import.
Streaming edits replace only the changed suffix, preserving folds in the unchanged
prefix. Older grammar loads are ignored and editor/theme observers are destroyed
on unmount. Long minified lines retain the existing viewer parsing guard.

`@streamdown/math` renders display math with KaTeX and `@streamdown/mermaid`
renders diagrams. Mermaid runs in strict security mode with HTML labels disabled.
KaTeX retains its default untrusted-input policy.

Code fences have a sticky language header with icon controls and tooltips.
Each block toolbar and visual viewer toolbar uses the shared `TooltipGroup`, as
does the composer footer: after the first tooltip opens, adjacent controls show
their tooltips immediately within the group's existing 400ms grace period.
Headers and bodies share `--code-block-background` (Ayu light/dark). The outline
uses `--border` and rounded clipping, including at the top corners. The header's
local geometry has three positions: flow, sticky and end. A divider fades in only
while sticky and disappears when the block's bottom reaches the header.
The extra top padding applies only while sticky and animates linearly over 200ms.
The duration and easing use
`--rich-block-header-padding-duration` and `--rich-block-header-padding-ease`.
An equal negative content margin animates with it, so code
lines and block height remain fixed. The end boundary uses the fully expanded
header height to prevent phase oscillation during that animation. Reduced motion
disables both transitions.

Header padding is configurable per container: `--rich-block-header-padding-x`
(12px), `--rich-block-header-padding-y` (8px) and
`--rich-block-header-sticky-padding` (16px extra top clearance while the
code header is sticky). The latter also keeps floating controls below the transcript
feather. Scroll, resize and folding recompute the position through one pure
function; listeners, observers and pending animation frames are cleaned up on unmount.

Tables, Mermaid diagrams, display math and charts have floating sticky icon
controls instead of a labeled header row. They appear on block hover or keyboard
focus (always on touch devices), with no sticky divider. Tables have no outer
border and both their top and bottom corners are rounded. Other rich blocks have
a token-based border. Mermaid has no added horizontal or bottom padding.
Ordinary paragraphs, lists, quotes, headings and inline code/math have no toolbar.

`vega-lite` and `vega` fences render charts using lazily loaded Vega packages.
Their axes, background and palette follow theme tokens. Specifications use inline
data; URL loaders, external links and image marks are disabled. Expressions run
through `vega-interpreter`, without dynamic code generation. Incomplete streamed
JSON waits for more input; invalid completed specifications show the source and
an icon to retry. New source, theme changes and unmount finalize the previous view;
stale asynchronous completions cannot replace a newer chart.

Mermaid, math and charts have Options and Expand icons. Their options menu offers
Show source, Copy as code, Copy as image and Download image. Show source opens a
read-only CodeMirror dialog using Mermaid, JSON or LaTeX syntax; it receives the
original source, including subsequent streamed updates. Inline, source and expanded
are mutually exclusive view modes; closing either dialog returns to inline.
Copy and download use the same rendered PNG, and download object URLs are released
after handoff. Export failures use the existing error toast. Floating controls
remain visible while their menu is open. Tables retain their single Copy control.
The shared
viewer also opens Markdown images on explicit click, preserving the rule against
automatic remote-image fetching. A viewer supports drag to pan, wheel or icon
buttons to zoom, reset, PNG copying and the standard dialog close/Escape actions.
Closing and reopening resets the view. A single reducer owns navigation:

| State | Event | Result |
|---|---|---|
| Idle | Pointer down | Dragging, owned by that pointer |
| Dragging | Matching move | Update translation |
| Dragging | Matching up/cancel/lost capture | Idle |
| Dragging | Another pointer | Ignore |
| Either | Zoom | Preserve the point under the cursor; clamp 10% to 800% |
| Either | Reset | Idle, 100%, centered |

Image load failures show an unavailable
message; reopening retries. Diagram and chart SVG exports capture the complete
visual rather than a clipped viewport; math and images use DOM rasterization.
Clipboard failures use the existing error feedback.

Copy uses the shared `useCopied` helper for feedback, clipboard errors and timer
cleanup. It copies raw code/Mermaid/TeX source (including folded lines) and
serializes tables as Markdown using Streamdown's table helper.

In a fresh or existing chat, `/test-chat-messages` displays removable local test messages.
The samples cover ordinary Markdown, code languages, foldable/long code, aligned
and long tables, Mermaid flowcharts/sequence diagrams, inline/display math,
Vega-Lite charts and an image that opens only on click.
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
