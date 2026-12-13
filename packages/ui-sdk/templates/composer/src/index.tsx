import { Button, Textarea, defineUiModule } from "@agent-harness/ui-sdk";

// A minimal composer. The host keeps the draft (it survives this plugin being disabled or crashing),
// sends through the same path as the built-in box and queues behind a running turn.
// Approvals and questions are answered by the host's own card above the box: this API cannot answer them.
export default defineUiModule((api) => {
  function Composer() {
    const composer = api.composer;
    if (composer === undefined) {
      return <div className="p-3 text-sm">This module needs the slot chat.composer on a host of contract 6.</div>;
    }
    const empty = composer.draft.trim() === "";
    const send = () => {
      const text = composer.draft;
      composer.setDraft("");
      composer.send(text).catch((error: unknown) => {
        composer.setDraft(text);
        api.toast(error instanceof Error ? error.message : "Could not send", "error");
      });
    };
    return (
      <div className="flex items-end gap-2 p-3">
        <Textarea
          className="flex-1"
          value={composer.draft}
          placeholder="Message"
          onChange={(event: { target: { value: string } }) => composer.setDraft(event.target.value)}
        />
        {composer.busy ? <Button variant="outline" onClick={() => composer.stop()}>Stop</Button> : null}
        <Button disabled={empty} onClick={send}>Send</Button>
      </div>
    );
  }
  return Composer;
});
