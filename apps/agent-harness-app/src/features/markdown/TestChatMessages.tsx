import { Button } from "@/components/ui/button";
import { Markdown } from "./Markdown";
import { XIcon } from "lucide-react";
import { Tip } from "../sidebar/Tip";

const longCode = Array.from({ length: 10 }, (_, index) => `function example${index}() {\n  const values = [1, 2, 3];\n  return values.map(value => {\n    return value * ${index + 1};\n  });\n}`).join("\n\n");
const longRows = Array.from({ length: 35 }, (_, index) => `| Row ${index + 1} | ${index % 2 === 0 ? "Supported" : "Pending"} | A table row for scrolling and sticky-header checks |`).join("\n");

const SAMPLE_IMAGE_URL = "https://example.com/image.png";
const previewImageUrl = (): string => typeof window === "undefined" ? SAMPLE_IMAGE_URL : new URL("/markdown-visual-preview.svg", window.location.href).href;

export const TEST_CHAT_MESSAGES = [
  "# Markdown test messages\n\nLocal preview: these samples are not sent to a model or saved in your conversation. Run `/test-chat-messages` again to show them, including from a fresh chat.",
  "## Ordinary Markdown\n\nA paragraph with **bold**, *italic*, ~~strikethrough~~, `inline code`, a [safe link](https://streamdown.ai), and a literal image placeholder: ![sample](https://example.com/image.png).\n\n### Lists\n\n- First item\n- Second item\n  - Nested item\n\n1. Ordered item\n2. Another item\n\n- [x] Completed task\n- [ ] Pending task\n\n> A blockquote with **formatting**.\n\n---",
  "## Foldable TypeScript code\n\n```typescript\n" + longCode + "\n```",
  "## C# (loaded on demand)\n\n```csharp\nusing System;\n\npublic class Example\n{\n    public string Name = \"Ayu highlighting\";\n    public int Count = 42;\n}\n```",
  "## Additional languages\n\n```python\ndef greet(name):\n    return f'Hello, {name}'\n```\n\n```powershell\n$message = 'Hello'\nWrite-Output $message\n```\n\n```rust\nfn main() {\n    println!(\"Hello\");\n}\n```\n\n```css\n.container {\n  display: grid;\n  gap: 1.5rem;\n}\n```\n\n```json\n{\n  \"enabled\": true,\n  \"count\": 42\n}\n```\n\n```bash\necho 'Hello from a shell'\n```\n\n```unknown-language\nLiteral <text> stays readable.\n```\n\n```\nPlain code without a language.\n```",
  "## Aligned table\n\n| Feature | Count | Status |\n|:---|---:|:---:|\n| Code folding | 12 | Ready |\n| Tables | 35 | Ready |\n\n## Long table\n\n| Feature | Status | Notes |\n|---|---|---|\n" + longRows,
  "## Mermaid flowchart\n\n```mermaid\ngraph TD\nA[Start] --> B{Ready?}\nB -->|Yes| C[Done]\nB -->|No| A\n```\n\n## Sequence diagram\n\n```mermaid\nsequenceDiagram\nUser->>App: Open a message\nApp->>Renderer: Render blocks\nRenderer-->>User: Formatted content\n```",
  "## KaTeX math\n\nInline math: $$E = mc^2$$.\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$\n\n$$\n\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}\n$$",
  "## Vega-Lite chart\n\n```vega-lite\n{\n  \"$schema\": \"https://vega.github.io/schema/vega-lite/v6.json\",\n  \"description\": \"Revenue by month\",\n  \"data\": {\n    \"values\": [\n      {\n        \"month\": \"Jan\",\n        \"revenue\": 28\n      },\n      {\n        \"month\": \"Feb\",\n        \"revenue\": 54\n      },\n      {\n        \"month\": \"Mar\",\n        \"revenue\": 43\n      },\n      {\n        \"month\": \"Apr\",\n        \"revenue\": 91\n      },\n      {\n        \"month\": \"May\",\n        \"revenue\": 81\n      },\n      {\n        \"month\": \"Jun\",\n        \"revenue\": 53\n      }\n    ]\n  },\n  \"mark\": \"bar\",\n  \"encoding\": {\n    \"x\": {\n      \"field\": \"month\",\n      \"type\": \"nominal\"\n    },\n    \"y\": {\n      \"field\": \"revenue\",\n      \"type\": \"quantitative\"\n    },\n    \"color\": {\n      \"field\": \"month\",\n      \"type\": \"nominal\"\n    }\n  }\n}\n```",
  "## Boundary cases\n\nA long line should scroll inside its code block.\n\n```text\nvery_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_very_long_identifier_\n```\n\n```text\n```\n\nLiteral HTML stays text: <b>not a rendered HTML tag</b>.\n\nA reference [link][sample] and a footnote[^sample].\n\n[sample]: https://streamdown.ai\n[^sample]: Footnote text for checking references.",
  "## End of samples\n\nCheck copy feedback, fold/unfold, horizontal overflow, light/dark colors, and header borders while scrolling both ways.",
].join("\n\n").replace("https://example.com/image.png", typeof window === "undefined" ? "https://example.com/image.png" : new URL("/markdown-visual-preview.svg", window.location.href).href);

export function TestChatMessages({ onClose }: { onClose: () => void }) {
  return <section data-slot="test-chat-messages" aria-label="Test chat messages" className="min-w-0 rounded-xl border p-3">
    <div className="mb-3 flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground">Rendering test messages</span><Tip label="Remove test messages"><Button variant="ghost" size="icon-xs" aria-label="Remove test messages" onClick={onClose}><XIcon /></Button></Tip></div>
    <Markdown>{TEST_CHAT_MESSAGES}</Markdown>
    <h2 className="mt-3 mb-2 text-base font-semibold">Incomplete streaming sample</h2>
    <Markdown streaming>{"Streaming **unfinished emphasis\n\n```ts\nfunction streamed() {\n  return 42;"}</Markdown>
  </section>;
}
