import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderTable } from "../Format";

// The protocol does not export the access enum (WorkspaceFolderView.access): kept in step with it here.
const ACCESS: readonly string[] = ["ask", "full"];

const foldersLs: Command = {
  path: ["folders", "ls"],
  summary: "The extra folders the model's file tools can reach, with their access",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha folders ls"],
  async run(ctx) {
    const page = await ctx.client.workspace.folders.list({});
    ctx.print(page, () => orNone(renderTable(["path", "access", "project"], page.items.map((f) => [f.path, f.access, f.project?.kind ?? ""])), page.items.length, "folders"));
  },
};

const foldersAdd: Command = {
  path: ["folders", "add"],
  summary: "Give the file tools a folder and make it a project (coding with git, else folder), or change its access (full needs an operator)",
  usage: "<absolute-path>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("access", "string", `${ACCESS.join(" or ")} (default ask: a write asks first)`, { value: "<access>" })],
  examples: ["agha folders add /srv/data", "agha folders add /srv/data --access full"],
  async run(ctx) {
    const access = ctx.flags.string("access");
    if (access !== undefined && !ACCESS.includes(access)) {
      throw new UsageError(`--access ${access}: one of ${ACCESS.join(", ")}`);
    }
    const folder = await ctx.client.workspace.folders.add({ path: ctx.args[0]!, ...(access === undefined ? {} : { access: access as never }) });
    ctx.print(folder, () => `${folder.path} (${folder.access})${folder.project === undefined ? "" : `, project ${folder.project.id} (${folder.project.kind})`}`);
  },
};

const foldersRm: Command = {
  path: ["folders", "rm"],
  summary: "Take a folder away from the file tools",
  usage: "<path>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha folders rm /srv/data --yes"],
  async run(ctx) {
    const path = ctx.args[0]!;
    if (!ctx.flags.bool("yes")) {
      const answer = await ctx.io.readLine(`remove folder ${path} from the file tools? [y/N] `);
      if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
        throw new UsageError("not removed: pass --yes, or answer y");
      }
    }
    const result = await ctx.client.workspace.folders.remove({ path });
    ctx.print(result, () => `removed ${path}`);
  },
};

export const FOLDER_COMMANDS: readonly Command[] = [foldersLs, foldersAdd, foldersRm];
