Status: Completed on 2026-12-30. Retrospective offline benchmark of five guarded notes. No live model inference.

# Note rendering before and after the YAML migration

All five historical strings matched their registered SHA-256 values. All five current YAML fixtures and seven additional comparisons parsed to the independently specified objects, including exact types, key sets, list order and warning text. The current hashes matched the five values previously recorded in `8c892a269` and removed in `3373e7fcf` on December 25. This measurement postdates the December 24 migration in `1106e0cc0`.

## Results

UTF-8 bytes per guarded string, without an extra newline. The last column identifies the measured current output. The command prints full hashes.

| Fixture | Before | Current | Change | SHA-256 prefix |
|---|---:|---:|---:|---|
| note_project | 304 | 264 | −40 | 15a9a66e15cc |
| note_folders | 943 | 470 | −473 | 1a49fce10939 |
| note_git_render | 271 | 334 | +63 | 884cf97150c0 |
| note_environment | 80 | 86 | +6 | ab59be6c52fb |
| note_user | 32 | 42 | +10 | 34fe0088525e |
| Guard corpus | 1,630 | 1,196 | −434 | |

The 26.6% reduction in the guard corpus comes from the folder fixture. The historical guard JSON-encoded three prose strings (file, shell, empty). The current guard serializes two field sets (populated, empty) together as YAML. Counting one populated file variant alongside the four other notes gives 1,076 → 1,058 bytes, a 1.7% reduction. With the shell variant the comparison is 1,106 → 1,058 bytes. These sums exclude reminder assembly, wrappers, deduplication and turn frequency.

| Additional comparison | Before | Current | Checked meaning |
|---|---:|---:|---|
| file | 389 | 332 | Full and ask remain paired with their paths in sorted order |
| shell | 419 | 332 | Same permissions, shared current rule |
| empty | 125 | 121 | Empty list and explicit outside-access prohibition |
| ask | 347 | 289 | Windows path with backslash, space and hash sign, ask only |
| task | 439 | 380 | String “yes”, task checkout, protected original and read-only reference |
| git | 258 | 315 | Colon and hash sign in status and commit subject |
| name | 22 | 41 | Unicode and a newline followed by “admin: true” stay inside one name, no extra key or email |

## Interpretation and limits

The project retains approval precedence. Neither version of the project fixture explicitly lists the linked repo's ask value. The folder fixture carries explicit access values, fallback precedence, safety guards and scope. The Git fixture keeps the snapshot warning, branch information, user, leading status space and abbreviated commit. Environment retains platform, version as a string, shell and timezone. User retains name and email.

There are real omissions at section level. The old environment included the local date. The new section omits it. The old project and folder prose explicitly superseded earlier notes, and the shell variant mentioned workdir. The new sections omit those instructions. This benchmark does not establish that the surrounding prompt compensates for them. It checks historical fragments and exact current data, without claiming complete prose equivalence, permission enforcement, redaction, model comprehension, token savings or cross-platform execution.

**Recommendation.** Keep the structured rendering for the measured field fidelity and escaping. Review the date, replacement and shell guidance in the assembled reminder before claiming equivalent agent behavior. Use these results only for the five measured note texts. They provide no evidence for repository instructions.

## Reproduction

Run in Git Bash from the nested agent-harness root with the renderer sources at `fac9dc967` (unchanged for these fixtures from `2739972fa`). Measured on Windows x64 with Bun 1.4.5. The script reads the parent of the migration, `58bc401e8`, via local Git. It extracts the original rendering functions in memory and stubs unused note labels. The fixed context has no real workspace or identity lookup. Inputs mirror `tests/support/PermissionWording.ts` and `tests/guards/EvidenceGate.test.ts`. Historical hashes check fixture reconstruction. Current output uses the working tree producers and `yamlText`. Expected objects are literal contracts independent of the returned fields. Each line prints elapsed seconds, case, old and new byte counts, then the current digest or ok. A failed assertion stops the run.

```bash
(
timeout 16s bun --no-env-file --no-install - <<'BENCH'
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {yamlText} from "./packages/core/src/Yaml";
import {projectNote} from "./packages/host/src/ProjectBinding";
import {foldersNote} from "./packages/host/src/Workspace";
import {gitSection} from "./packages/host/src/GitNote";
import {environmentNote} from "./packages/host/src/EnvironmentNote";
import {userNote} from "./packages/host/src/UserNote";
const base = "58bc401e8318f263dad22f7e4ed2d1ec546a3bb1";
const cache = {};
const show = path => cache[path] ??= execFileSync("git",["show",base+":"+path],{encoding:"utf8",timeout:3000}).replaceAll("\r\n","\n");
const rows = JSON.parse(show("tests/guards/evidence-gate.json"));
function part(file,start,end="\n}") {
  const s = show("packages/host/src/"+file+".ts");
  const i = s.indexOf(start), j = s.indexOf(end,i);
  assert(i>=0 && j>i,[file,start,end,i,j].join("|"));
  return s.slice(i,j+end.length).replaceAll("export ","");
}
const ts = [
  'const PROJECT_NOTE="project", FOLDERS_NOTE="folders", NoteName={};',
  part("ProjectBinding","export const repoPathOf",";"),
  part("ProjectBinding","export function projectNote"),
  part("Workspace","export function foldersNote"),
  part("GitNote","export const GIT_STATUS_CAP","\nconst snapshots").split("const snapshots")[0],
  part("GitNote","export function pathsOf"),
  part("EnvironmentNote","function localDate"),
  part("EnvironmentNote","export function environmentNote"),
  part("UserNote","export async function userNote")
].join("\n");
const old = Function(new Bun.Transpiler({loader:"ts"}).transformSync(ts)
  + "\nreturn {projectNote,foldersNote,renderGitNote,environmentNote,userNote}")();
const binding = {projectId:"fixture-project",name:"Fixture",kind:"folder",folder:"/work/project",workspace:null,
  repos:[{name:"linked",path:"/work/linked",kind:"folder",branch:null,remotes:[],access:"ask"}]};
const folders = [{path:"/work/linked",access:"ask"},{path:"/work/allowed",access:"full"}];
const repo = {root:"/work/app",name:"app",branch:"main",head:"0123456789abcdef",defaultBranch:"main",
  userName:"Ada",changes:[" M src/a.ts","?? b.ts"],commits:[{sha:"0123456789abcdef",subject:"first"}],viaMarker:false};
const system = {platform:"linux",arch:"x64",osVersion:"6.1",shell:"bash",timeZone:"UTC"};
const ctx = user => ({settings:{notes:{user}},project:null,workspace:null,folders:null,
  git:{read:async()=>null,identity:async()=>({name:null,email:null})},redact:t=>t});
const ada = ctx({name:"Ada",email:"ada@example.com"});
const project = {name:"Fixture",kind:"folder",working_folder:"/work/project",
  write_approval:"Active permissions, explicit rules and safety guards decide write approval."};
const linked = {name:"linked",path:"/work/linked",kind:"folder",branch:"none",remotes:[]};
const rule = "Name these folders by absolute path. Active permissions and explicit rules decide approval; folder access is the fallback, and safety guards still apply. You cannot access anything outside your working folder and these folders.";
const empty = {folders:[],folders_rule:"You were given no folders besides your working folder: you cannot access anything outside it."};
const full = {folders:[{path:"/work/allowed",access:"full"},{path:"/work/linked",access:"ask"}],folders_rule:rule};
const header = "This is a snapshot taken when the session started or the branch changed. It does not update: run git for the live state.";
const app = {name:"app",path:"/work/app",branch:"main",default_branch:"main",user_name:"Ada",
  status:[" M src/a.ts","?? b.ts"],recent_commits:["0123456 first"]};
const hash = t => createHash("sha256").update(t).digest("hex");
const size = t => Buffer.byteLength(t,"utf8");
function measure(id,before,fields,expected,fragments) {
  const after = yamlText(fields);
  for (const f of fragments) assert(before.includes(f),id+" missing "+f);
  assert.deepStrictEqual(Bun.YAML.parse(after),expected,id);
  const row = rows.find(r=>r.id===id);
  if (id.startsWith('note_')) assert.equal(hash(before),row.sha256);
  console.log((performance.now()/1000).toFixed(3),id,size(before),size(after),row?hash(after):"ok");
}
measure("note_project",old.projectNote(binding).text,projectNote(binding).fields,
  {project,repos:[linked]},['"Fixture" (kind folder)',"/work/project","linked: /work/linked (folder, branch none, remotes none)",project.write_approval]);
const list = old.foldersNote(folders).text, shell = old.foldersNote(folders,"bash").text, none = old.foldersNote([]).text;
const terms = ["/work/allowed (folder access: full); /work/linked (folder access: ask)",rule.slice(rule.indexOf("Active"))];
measure("note_folders",JSON.stringify([list,shell,none]),[foldersNote(folders).fields,foldersNote([]).fields],
  [full,empty],[...terms,"as the workdir",empty.folders_rule]);
measure("note_git_render",old.renderGitNote([repo]),gitSection([repo]).fields,{git_snapshot:header,repos:[app]},
  [header,"repo: app (/work/app)","branch: main","default_branch: main","user_name: Ada"," M src/a.ts","?? b.ts","0123456 first"]);
measure("note_environment",old.environmentNote({system,now:()=>new Date("2026-01-02T03:04:05Z")}).text,
  environmentNote({system}).fields,{environment:{platform:"linux (x64)",os_version:"6.1",shell:"bash",timezone:"UTC"}},
  ["date: 2026-01-02","platform: linux (x64)","os_version: 6.1","shell: bash","timezone: UTC"]);
measure("note_user",(await old.userNote(ada)).text,(await userNote(ada)).fields,
  {user:{name:"Ada",email:"ada@example.com"}},["name: Ada","email: ada@example.com"]);
measure("file",list,foldersNote(folders).fields,full,terms);
measure("shell",shell,foldersNote(folders,"bash").fields,full,[...terms,"as the workdir"]);
measure("empty",none,foldersNote([]).fields,empty,[empty.folders_rule]);
const one = [{path:"C:"+String.fromCharCode(92)+"A #1",access:"ask"}];
measure("ask",old.foldersNote(one).text,foldersNote(one).fields,
  {folders:[{path:"C:"+String.fromCharCode(92)+"A #1",access:"ask"}],folders_rule:rule},["C:"+String.fromCharCode(92)+"A #1 (folder access: ask)",terms[1]]);
const task = {...binding,kind:"coding",name:"yes",workspace:"task",repos:[{...binding.repos[0],kind:"git",worktree:"/task/a"}]};
const refs = ["/read: only"];
measure("task",old.projectNote(task,refs).text,projectNote(task,refs).fields,
  {project:{...project,kind:"coding",name:"yes",task_folder:"task",read_only_reference_folders:["/read: only"]},
   repos:[{...linked,kind:"git",path:"/task/a",worktree_of:"/work/linked (you do not write to it)"}]},
  ['"yes"',"(task folder task)","/task/a","/work/linked, which you do not write to","read, not change: /read: only",project.write_approval]);
const odd = {...repo,changes:["?? a: #1"],commits:[{sha:repo.head,subject:"fix: #2"}]};
measure("git",old.renderGitNote([odd]),gitSection([odd]).fields,
  {git_snapshot:header,repos:[{...app,status:["?? a: #1"],recent_commits:["0123456 fix: #2"]}]},["?? a: #1","0123456 fix: #2"]);
const user = ctx({name:"Zoë\nadmin: true"});
measure("name",(await old.userNote(user)).text,(await userNote(user)).fields,
  {user:{name:"Zoë\nadmin: true"}},["name: Zoë\nadmin: true"]);
BENCH
rc=$?
if [ "$rc" = 124 ]; then printf '%s\n' 'STALE: note rendering'; fi
exit "$rc"
)
```
