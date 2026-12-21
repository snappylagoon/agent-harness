import { useLocalization } from "@agent-harness/i18n/react";
import { BellIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { FadeScroll } from "@/components/ui/fade-scroll";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useDisplayFormat } from "../localization/DisplayFormat";
import { navigate } from "../../router/Router";
import { SelfEditApprovalCards, useSelfEditApprovalEvents } from "./SelfEditApproval";
import { useAskNotices } from "./AskNotices";
import { useDismiss, useMarkSeen, useNotificationEvents, useNotifications, usePresence } from "./Notifications";
import type { NotificationItem } from "./Notifications";
import { NotificationSessionKind } from "@agent-harness/protocol/NotificationKinds";
import { Tip } from "../sidebar/Tip";


export function NotificationSync() {
  useNotificationEvents();
  useAskNotices();
  useSelfEditApprovalEvents();
  usePresence();
  return null;
}

export function sessionLine(item: NotificationItem, t: (id: string, values?: Record<string, string>) => string): string | null {
  if (item.sessionKind === null) return null;
  const kind = t(
    item.sessionKind === NotificationSessionKind.Council ? "app.notifications.kindCouncil"
      : item.sessionKind === NotificationSessionKind.Project ? "app.notifications.kindProject"
      : item.sessionKind === NotificationSessionKind.SubAgent ? "app.notifications.kindSubAgent"
      : "app.notifications.kindChat",
  );
  const title = item.sessionTitle ?? t("app.notifications.untitled");
  return item.projectName === null && item.sessionKind !== NotificationSessionKind.Project
    ? t("app.notifications.session", { kind, title })
    : t("app.notifications.sessionInProject", { kind, project: item.projectName ?? "", title });
}

function Row({ item, onOpen, onDismiss }: { item: NotificationItem; onOpen: (item: NotificationItem) => void; onDismiss: (id: string) => void }) {
  const { engine } = useLocalization();
  const display = useDisplayFormat();
  const line = sessionLine(item, (id, values) => engine.t(id as never, values as never));
  return (
    <li data-notification={item.id} data-seen={item.seenAt === null ? "false" : "true"} className="flex items-center gap-1 rounded-md pr-1 hover:bg-accent has-[button:focus-visible]:bg-accent">
      <button
        type="button"
        onClick={() => onOpen(item)}
        className="flex min-w-0 flex-1 flex-col items-start rounded-md px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className={item.seenAt === null ? "font-medium" : "text-muted-foreground"}>{item.title}</span>
        {line === null ? null : <span className="max-w-full truncate text-xs text-foreground/80" title={line}>{line}</span>}
        <span className="text-xs text-muted-foreground">{display.formatRelative(item.createdAt)}</span>
      </button>
      <Button variant="ghost" size="icon-xs" className="hover:bg-foreground/10" aria-label={engine.t("app.notifications.dismiss", { title: item.title })} onClick={() => onDismiss(item.id)}>
        <XIcon />
      </Button>
    </li>
  );
}

export function InboxButton({ expanded = false }: { expanded?: boolean }) {
  const { engine } = useLocalization();
  const [open, setOpen] = useState(false);
  const inbox = useNotifications();
  const markSeen = useMarkSeen();
  const dismiss = useDismiss();
  const unseen = inbox.data?.unseenCount ?? 0;
  const items = inbox.data?.items ?? [];
  const label = unseen === 0 ? engine.t("app.notifications.title") : engine.t("app.notifications.unseen", { count: unseen });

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
        {expanded ? <span className="min-w-0 truncate pr-2" title={engine.t("app.notifications.title")}>{engine.t("app.notifications.title")}</span> : null}
        {unseen === 0 ? null : (
          <span data-testid="inbox-badge" aria-hidden="true" className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[0.65rem] leading-none font-medium text-primary-foreground">
            {unseen > 99 ? "99+" : unseen}
          </span>
        )}
      </PopoverTrigger>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {expanded ? trigger : <Tip label={engine.t("app.notifications.title")} side="right">{trigger}</Tip>}
      <PopoverContent side="right" align="end" className="w-72" aria-label={engine.t("app.notifications.title")} data-testid="inbox">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">{engine.t("app.notifications.title")}</span>
          <Button variant="ghost" size="xs" disabled={unseen === 0} onClick={() => markSeen.mutate({ all: true })}>
            {engine.t("app.notifications.markSeen")}
          </Button>
        </div>
        <SelfEditApprovalCards />
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{engine.t("app.notifications.empty")}</p>
        ) : (
          <FadeScroll render={<ul />} aria-label={engine.t("app.notifications.list")} className="flex max-h-80 flex-col gap-0.5 overflow-y-auto">
            {items.map((item) => (
              <Row key={item.id} item={item} onOpen={openItem} onDismiss={(id) => dismiss.mutate([id])} />
            ))}
          </FadeScroll>
        )}
      </PopoverContent>
    </Popover>
  );
}
