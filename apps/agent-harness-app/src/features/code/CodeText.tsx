import { CodeBlock, CodeBlockContent, CodeBlockHeader, CodeBlockTitle } from "@/components/ui/code-block";

// Text that is code or data (a setting value, tool input, a trace line) in a Code Block. It is always a text child, never HTML.

export function CodeText({ children, title, variant, wrap = true }: { children: string; title?: string; variant?: "default" | "destructive"; wrap?: boolean }) {
  return (
    <CodeBlock size="sm" variant={variant}>
      {title === undefined ? null : (
        <CodeBlockHeader>
          <CodeBlockTitle>{title}</CodeBlockTitle>
        </CodeBlockHeader>
      )}
      <CodeBlockContent wrap={wrap} className="max-h-64">{children}</CodeBlockContent>
    </CodeBlock>
  );
}
