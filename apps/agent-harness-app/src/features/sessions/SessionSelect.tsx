import { EntityPicker } from "@/components/ui/entity-picker";
import { useSessionList } from "../pickers/Hooks";

// The session picker of the screens that work on one session at a time (attachments, memory, cost). It shares the sessions list query.

export function SessionSelect({ value, onChange, label = "Session" }: { value: string | null; onChange: (id: string) => void; label?: string }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span aria-hidden="true">{label}</span>
      <div className="w-72 max-w-full">
        <EntityPicker kind="sessions" variant="popover" ariaLabel={label} placeholder="Choose a session" value={value} onChange={onChange} />
      </div>
    </div>
  );
}

/** The chosen session, else the one the address names, else the first of the list. */
export function useChosenSession(chosen: string | null, fromAddress: string | null): string | null {
  const sessions = useSessionList();
  return chosen ?? fromAddress ?? sessions.data?.[0]?.id ?? null;
}
