type NoticeAction = { readonly actionId: string; readonly notification: { readonly id: number } | null };

// Only a tap carrying the original notice id may navigate. Window focus is unrelated.
export class NoticeActions {
  private readonly pending = new Map<number, () => void>();

  register(open: () => void): number {
    let id: number;
    do {
      id = crypto.getRandomValues(new Uint32Array(1))[0]! >>> 1;
    } while (id === 0 || this.pending.has(id));
    // Dismissed toasts need not generate an event.
    if (this.pending.size >= 64) this.pending.delete(this.pending.keys().next().value!);
    this.pending.set(id, open);
    return id;
  }

  handle = ({ actionId, notification }: NoticeAction): void => {
    if (actionId !== "tap" || notification === null) return;
    const open = this.pending.get(notification.id);
    this.pending.delete(notification.id);
    open?.();
  };
}
