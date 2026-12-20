import { useCallback, useId } from "react";
import { Textarea } from "@/components/ui/textarea";

import { DocumentMarkdown, MarkdownLink } from "../markdown/Markdown";
import { issueReferenceNumber, linkIssueReferences } from "./IssueReferences";

const rehypePlugins = [linkIssueReferences];

export function IssueDescription({ text, onOpenIssue }: { text: string; onOpenIssue?: (number: number) => void }) {
  const link = useCallback<typeof MarkdownLink>((props) => {
    const number = issueReferenceNumber(props.href);
    if (number === null || onOpenIssue === undefined) return <MarkdownLink {...props} />;
    return (
      <button type="button" className="text-primary underline underline-offset-4 hover:opacity-80" onClick={() => onOpenIssue(number)}>
        {props.children}
      </button>
    );
  }, [onOpenIssue]);
  return <DocumentMarkdown text={text} link={link} rehypePlugins={rehypePlugins} />;
}

export function IssueDescriptionField({ value, onChange, rows }: { value: string; onChange: (value: string) => void; rows: number }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label className="text-sm font-medium" htmlFor={id}>Description</label>
      <Textarea id={id} aria-describedby={id + "-help"} value={value} onChange={(event) => onChange(event.target.value)} rows={rows} maxLength={20_000} />
      <p className="text-xs text-muted-foreground" id={id + "-help"}>Markdown is supported. Use #123 to reference a task in this project.</p>
    </div>
  );
}
