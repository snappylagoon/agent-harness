import { SelfEditCreate, fromWire } from "@agent-harness/protocol";
import { UsageError } from "../Args";
import { flag, type Command } from "../Command";
import { IN_FLAG, readJsonInput } from "../Input";
import { renderPairs } from "../Format";
const show = (job: { jobId: string; phase: string; revision: number; attempt: number }) => renderPairs([
  ["job", job.jobId], ["phase", job.phase], ["revision", String(job.revision)], ["attempt", String(job.attempt)],
]);
const create: Command = {
  path: ["self-edit", "create"], summary: "Request scoped local self-edit work from a JSON request", usage: "", min: 0, max: 0, client: true,
  flags: [IN_FLAG], examples: ["agha self-edit create --in request.json"],
  async run(ctx) {
    const parsed = SelfEditCreate.safeParse(await readJsonInput(ctx.io, ctx.flags.string("in") ?? "-"));
    if (!parsed.success) throw new UsageError("invalid self-edit request; use snake_case fields and explicit target, authorization and deadline");
    const result = await ctx.client.selfEdit.create(fromWire(SelfEditCreate, parsed.data) as never);
    ctx.print(result, () => show(result));
  },
};
const status: Command = {
  path: ["self-edit", "status"], summary: "Read durable self-edit status", usage: "<job-id>", min: 1, max: 1, client: true,
  flags: [], examples: ["agha self-edit status job-id"],
  async run(ctx) { const result = await ctx.client.selfEdit.status({ jobId: ctx.args[0]! }); ctx.print(result, () => show(result)); },
};
function command(kind: "cancel" | "retry"): Command {
  return { path: ["self-edit", kind], summary: `Request self-edit ${kind}`, usage: "<job-id>", min: 1, max: 1, client: true,
    flags: [flag("command-id", "string", "Stable id for replay of this command"), flag("expected-revision", "string", "Revision read from status")],
    examples: [`agha self-edit ${kind} job-id --command-id command-1 --expected-revision 0`],
    async run(ctx) {
      const commandId = ctx.flags.string("command-id");
      const raw = ctx.flags.string("expected-revision");
      const expectedRevision = Number(raw);
      if (!commandId || !/^[A-Za-z0-9_-]{1,128}$/.test(commandId) || raw === undefined || !/^\d+$/.test(raw) || !Number.isSafeInteger(expectedRevision)) throw new UsageError("give --command-id and a nonnegative --expected-revision");
      const result = await ctx.client.selfEdit[kind]({ jobId: ctx.args[0]!, commandId, expectedRevision });
      ctx.print(result, () => show(result));
    },
  };
}
export const SELF_EDIT_COMMANDS: readonly Command[] = [create, status, command("cancel"), command("retry")];
