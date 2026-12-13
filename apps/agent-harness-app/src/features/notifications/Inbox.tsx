import { BellIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatRelative } from "../../lib/Format";
import { navigate } from "../../router/Router";
import { SelfEditApprovalCards, useSelfEditApprovalEvents } from "./SelfEditApproval";
import { useAskNotices } from "./AskNotices";
import { useDismiss, useMarkSeen, useNotificationEvents, useNotifications, usePresence } from "./Notifications";
import type { NotificationItem } from "./Notifications";
import { Tip } from "../sidebar/Tip";

// The inbox: a bell with the unseen count in the shell rail footer and a popover with the list (fixed title, time; a click opens the session and marks the item
// seen; a dismiss button; "Mark all seen"). `NotificationSync` is what keeps it live: the bus subscription, the presence and the OS notice.

/** Mounted once by the shell: the subscription to `notification.*`, the OS notice and the presence report. */
export function NotificationSync() {
  useNotificationEvents();
  useAskNotices();
  useSelfEditApprovalEvents();
  usePresence();
  return null;
}

function Row({ item, onOpen, onDismiss }: { item: NotificationItem; onOpen: (item: NotificationItem) => void; onDismiss: (id: string) => void }) {
  return (
    <li data-notification={item.id} data-seen={item.seenAt === null ? "false" : "true"} className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => onOpen(item)}
        className="flex min-w-0 flex-1 flex-col items-start rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className={item.seenAt === null ? "font-medium" : "text-muted-foreground"}>{item.title}</span>
        <span className="text-xs text-muted-foreground">{formatRelative(item.createdAt)}</span>
      </button>
      <Button variant="ghost" size="icon-xs" aria-label={`Dismiss ${item.title}`} onClick={() => onDismiss(item.id)}>
        <XIcon />
      </Button>
    </li>
  );
}

export function InboxButton({ expanded = false }: { expanded?: boolean }) {
  const [open, setOpen] = useState(false);
  const inbox = useNotifications();
  const markSeen = useMarkSeen();
  const dismiss = useDismiss();
  const unseen = inbox.data?.unseenCount ?? 0;
  const items = inbox.data?.items ?? [];
  const label = unseen === 0 ? "Notifications" : `Notifications, ${unseen} unseen`;

  const openItem = (item: NotificationItem): void => {
    if (item.seenAt === null) {
      markSeen.mutate({ ids: [item.id] });
    }
    if (item.sessionId !== null) {
      setOpen(false);
      navigate(`/sessions/${item.sessionId}`);
    }
  };

  const trigger = (
      <PopoverTrigger render={<Button variant="ghost" size="icon" aria-label={label} data-testid="inbox-button" className={`relative h-(--chrome-control-height) shrink-0 justify-start gap-0 border-0 p-0 text-muted-foreground ${expanded ? "w-full" : "w-(--chrome-control-height)"}`} />}>
        <span className="flex size-(--chrome-control-height) shrink-0 items-center justify-center"><BellIcon aria-hidden="true" /></span>
        {expanded ? <span className="whitespace-nowrap pr-2">Notifications</span> : null}
        {unseen === 0 ? null : (
          <span data-testid="inbox-badge" aria-hidden="true" className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[0.65rem] leading-none font-medium text-primary-foreground">
            {unseen > 99 ? "99+" : unseen}
          </span>
        )}
      </PopoverTrigger>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {expanded ? trigger : <Tip label="Notifications" side="right">{trigger}</Tip>}
      <PopoverContent side="right" align="end" className="w-72" aria-label="Notifications" data-testid="inbox">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">Notifications</span>
          <Button variant="ghost" size="xs" disabled={unseen === 0} onClick={() => markSeen.mutate({ all: true })}>
            Mark all seen
          </Button>
        </div>
        <SelfEditApprovalCards />
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing new.</p>
        ) : (
          <ul aria-label="Notification list" className="flex max-h-80 flex-col gap-0.5 overflow-y-auto">
            {items.map((item) => (
              <Row key={item.id} item={item} onOpen={openItem} onDismiss={(id) => dismiss.mutate([id])} />
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
