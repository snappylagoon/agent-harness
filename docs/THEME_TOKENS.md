# Base shadcn theme contract

`apps/agent-harness-app/src/theme/tokens.css` owns the desktop app's theme values,
Tailwind mappings, dark variant, Geist font family and radius scale. `src/index.css`
imports it after the library styles and keeps the application rules and base layer.
The contract is for the existing shadcn components on Base UI. It introduces no
daisyUI dependency, ReUI palette, theme registry or theme editor.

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

## Application extensions

These are runtime custom properties, consumed directly with Tailwind arbitrary
property utilities. They are not aliases to identically named `@theme` variables.

| Property | Default | Current consumption |
| --- | --- | --- |
| `--radius-field` | `var(--radius)` (10px at a 16px root) | Input radius |
| `--radius-selector` | `calc(var(--radius) * 0.8)` | Reserved for selector adapters |
| `--radius-box` | `calc(var(--radius) * 1.4)` | Reserved for container adapters |
| `--size-field` | Eight Tailwind spacing units (32px by default) | Input height |
| `--size-selector` | Four Tailwind spacing units (16px by default) | Reserved for selector adapters |
| `--border-width` | `1px` | Input border width |
| `--depth` | `0` (unitless, effects off) | Reserved; no shadow/elevation adapter |
| `--noise` | `0` (unitless, effects off) | Reserved; no texture adapter |

Input's other styles, props and behavior remain the same. A caller's `className`
can still supply an explicit height, radius or border width. Other components,
including InputGroup, Textarea, Button, Checkbox, Select and Card, retain their
existing size and radius utilities. Setting these extensions does not resize or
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
