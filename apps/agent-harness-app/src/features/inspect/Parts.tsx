import type { ReactNode } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Spinner } from "@/components/ui/spinner";

import { messageOf } from "../../lib/Errors";

export const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="flex flex-col gap-1.5" aria-label={title}>
    <h3 className="text-sm font-medium">{title}</h3>
    {children}
  </section>
);

export const Muted = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>;

export function Loading({ what, error }: { what: string; error: unknown }) {
  return error === null || error === undefined ? (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner className="size-4" />
      Loading {what}
    </div>
  ) : (
    <ProblemAlert message={messageOf(error)} />
  );
}
