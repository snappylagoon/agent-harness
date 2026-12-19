# Base shadcn theme contract

`apps/agent-harness-app/src/theme/tokens.css` owns the desktop app's theme values,
Tailwind mappings, dark variant, Geist font family and radius scale. `src/index.css`
imports it after the library styles and keeps the application rules and base layer.
The contract is for the existing shadcn components on Base UI. It introduces no
daisyUI dependency, ReUI palette, theme registry or theme editor.

The base layer in `src/index.css` gives enabled buttons, button roles, tabs and
selectable menu/list options the pointer cursor. It covers shared components and
native model-picker rows. Native, ARIA and data-disabled states are excluded;
explicit cursor utilities (such as resize, drag or not-allowed) still take priority.

## Standard tokens

`:root` supplies light values; `.dark` supplies dark values. The existing
`ThemeProvider` and `public/theme-init.js` select `html.light` or `html.dark` and
`color-scheme`. Light/dark/system selection and `agent-harness-theme` storage are
unchanged. See [APP.md](APP.md#the-ui) for the selection controls.

The standard runtime colors are `--background`, `--foreground`, `--card`,
`--card-foreground`, `--popover`, `--popover-foreground`, `--primary`,
`--primary-foreground`, `--secondary`, `--secondary-foreground`, `--muted`,
`--muted-foreground`, `--accent`, `--accent-foreground`, `--destructive`, `--border`,
`--input`, `--ring`, `--chart-1` through `--chart-5`, and `--sidebar` with its
foreground, primary, primary-foreground, accent, accent-foreground, border and
ring variants. Tailwind's inline `--color-*` mappings make utilities such as
`bg-primary`, `text-muted-foreground` and `border-border` follow those values.
The dock maps its own colors to the same runtime tokens.

`--border` is a **color**, never a width. `--radius` remains `0.625rem`, with
Tailwind sm/md/lg/xl/2xl/3xl/4xl radii at 0.6/0.8/1/1.4/1.8/2.2/2.6 times that
value. Geist Variable remains the sans and heading font; Tailwind's mono font
default is retained.

## App chrome geometry

Persistent application headers, footers and tab strips share `--chrome-height`
(`40px`); their buttons and single-line controls share `--chrome-control-height`
(`32px`). Define these values once in the owning token stylesheet. Consumers use
the tokens rather than separate `h-10`, `h-8` or pixel declarations.

Rows include their borders in the 40px height, do not shrink or wrap taller, and
center their 32px controls. Long labels truncate or scroll horizontally while
remaining accessible. The project selector owns its own 40px content-sidebar footer row, above
the separate 40px navigation row (80px total by default). A narrow navigation rail can stack 40px action rows; its two footer
actions remain two rows. Its collapsed width stays 40px and its expanded width
stays 160px, independent of the content sidebar's width.

This contract covers application chrome, including chat headers and dock/panel
tabs. Content headings, cards, transcript blocks, dialog bodies and the multiline
composer are not fixed-height chrome. Existing behavioral state, navigation,
focus, menus, resizing and scroll ownership remain with their current owners.

At every width, the shell uses `--sidebar` behind the rail, sidebars
and central outer frame. Actual main body containers use a 1px `--border`
outline, `--radius-xl` corners and `--background`. Dock bodies and bodies below
existing route/tab headers have a 4px side and 8px bottom inset. Each dock group's
tab strip has the same 4px side inset, so its tabs align with the body in split layouts;
adjacent tab hitboxes remain contiguous. Headerless
routed bodies have an 8px inset. Workspace headers retain their sidebar control
at every width; below 768px it opens the existing sidebar sheet. See the shell
surface composition in [APP.md](APP.md).

## Application extensions

These are runtime custom properties, consumed directly with Tailwind arbitrary
property utilities. They are not aliases to identically named `@theme` variables.

| Property | Default | Current consumption |
| --- | --- | --- |
| `--code-block-background` | Ayu light `#fcfcfc`, dark `#10141c` | Same surface for fenced-code header, editor and loading fallback |
| `--rich-block-header-padding-x` | `12px` | Rich-block header horizontal padding |
| `--rich-block-header-padding-y` | `8px` | Rich-block header vertical padding |
| `--rich-block-header-sticky-padding` | `16px` | Extra top clearance animated only while the code header is sticky; also offsets sticky floating controls below the feather |
| `--rich-block-header-padding-duration` | `200ms` | Matched header padding and body compensation transitions; reduced motion disables both |
| `--rich-block-header-padding-ease` | `linear` | Sticky padding animates at a constant rate |
| `--scrollbar-size` | `6px` | Thin native vertical/horizontal tracks, Base UI ScrollArea tracks and Xterm's custom track; native engines without pixel sizing use their thin track |
| `--diff-added` | `oklch(0.65 0.16 145)` | File-change addition counts and CodeMirror inserted-line backgrounds; exposed as `text-diff-added` |
| `--radius-field` | `var(--radius)` (10px at a 16px root) | Input radius |
| `--radius-selector` | `calc(var(--radius) * 0.8)` | Reserved for selector adapters |
| `--radius-box` | `calc(var(--radius) * 1.4)` | Reserved for container adapters |
| `--composer-radius` | `16px` | Chat composer's outer InputGroup surface |
| `--composer-action-radius` | `9999px` | Composer Send, Queue, Save edit and Cancel edit buttons |
| `--size-field` | Eight Tailwind spacing units (32px by default) | Input height |
| `--size-selector` | Four Tailwind spacing units (16px by default) | Reserved for selector adapters |
| `--border-width` | `1px` | Input border width |
| `--depth` | `0` (unitless, effects off) | Reserved; no shadow/elevation adapter |
| `--noise` | `0` (unitless, effects off) | Reserved; no texture adapter |

Chat history reserves a stable scrollbar gutter even when its content fits.
The existing fade-scroll measurement exposes `--scrollbar-gutter` on the chat
column; the composer uses that measured logical end inset to match the message
content's left and right edges, including overlay-scrollbar and RTL layouts.
Intentionally hidden scrollbars, such as tab strips, stay hidden.
Pixel-sized Chromium scrollbars retain `scrollbar-color: auto`: a non-auto
standardized color bypasses their WebKit width rules and changes the gutter.
Thumb colors use the shared pseudo-element styling instead, including during
automatic transcript scrolling.

Input's other styles, props and behavior remain the same. A caller's `className`
can still supply an explicit height, radius or border width. Other components,
including InputGroup, Textarea, Button, Checkbox, Select and Card, retain their
existing size and radius utilities unless a caller opts into its own adapter, as
the chat composer does with its two dedicated radius tokens. Setting these extensions does not resize or
restyle them. Depth and noise have no visual effect until an adapter defines how
to interpret them; they are not promises of automatic third-party consumption.

To author a theme, edit the owning stylesheet, or load overrides after it. Use
`.dark` for dark-only values. For example:

```css
:root {
  --radius-field: 0.25rem;
  --size-field: 2.5rem;
  --border-width: 2px;
}
.dark {
  --primary: oklch(0.8 0.1 250);
}
```

Runtime properties can also be overridden on a component or wrapper. Keep aliases
acyclic: do not add `--radius-field: var(--radius-field)` in `@theme inline`.
Use `rounded-(--radius-field)`, `h-(--size-field)` and
`border-(length:--border-width)` when an adapter explicitly opts in.

## Easing curves, springs and the sidebar motion

`src/theme/easing.css` (generated by `bun scripts/GenerateEasing.ts`, checked by `tests/app/Easing.test.ts`) holds the curves and springs of
[easing.dev](https://www.easing.dev) by Lochie Axon as custom properties: 28 curves as `--ease-<name>` (`anticipate`, `quick-out`,
`overshoot-out`, `swift-out`, `snappy-out`, `in-out`, `in-`, `out-` and `in-out-` of `quad`, `cubic`, `quart`, `quint`, `expo`, `circ`,
`in-out-base`, `in`, `out`, `linear`) and 10 springs (`bouyant`, `elegant`, `bob`, `fling`, `swift`, `float`, `slow`, `snap`, `stern`,
`boingoingoing`) as `--spring-<name>`, a CSS `linear()` sampled from the spring's stiffness, damping and mass, with `--spring-<name>-duration`,
the time it needs to settle. Use a spring with its duration: `transition: width var(--spring-snap-duration) var(--spring-snap)`.

The shell rail and the content sidebar open with `--sidebar-open-duration` (280 ms) and `--sidebar-open-ease` (snappy out) and close with the
shorter `--sidebar-close-duration` (170 ms) and `--sidebar-close-ease` (quick out), both in `tokens.css`. Dragging the rail's handle is not eased;
no animation under `prefers-reduced-motion`. The left sidebar sits in its own flow slot beside the rail, so it follows the rail's width every frame.

Rich-block header padding inherits from its container and can be overridden without
changing the component. For example:

```css
.chat-transcript-column {
  --rich-block-header-sticky-padding: 20px;
}
.compact-preview {
  --rich-block-header-padding-x: 8px;
  --rich-block-header-padding-y: 4px;
  --rich-block-header-sticky-padding: 0px;
}
```

Code surfaces retain the same header/body color when `--code-block-background`
is overridden; table headers remain transparent.

Workspace tab width uses `--workspace-tab-width` (12rem). Overflowing labels use
`--text-fade-width` (20px); short labels remain fully opaque.
