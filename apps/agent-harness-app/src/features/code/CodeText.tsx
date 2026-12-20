import { CodeBlock, CodeBlockContent, CodeBlockHeader, CodeBlockTitle } from "@/components/ui/code-block";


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
