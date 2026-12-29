import { AssignmentReviewMode } from "@agent-harness/core/AssignmentReview";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { BracesIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DefaultMark } from "@/components/ui/default-mark";
import { Disclosure } from "@/components/ui/disclosure";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

import { useTaskBoardAvailable } from "../board/Available";
import { effortLabel, entryOf, resolvedModel } from "../chat/Models";
import { useOfferings } from "../models/Offerings";
import { ModelPicker } from "../models/ModelPicker";
import { navigate } from "../../router/Router";
import { MEMORY_ROUTE } from "../../screens/memory/paths";
import { withQuery } from "../../lib/Hash";
import { EntityPicker } from "@/components/ui/entity-picker";
import { useBrowserProfileList } from "../pickers/Hooks";
import { missingProfileName } from "./BrowserProfileRefs";
import { GenerationSection } from "./GenerationSection";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import {
  AUTO_RENAME_PATH,
  COMPACTION_ENABLED_PATH,
  COMPACTION_MODE_PATH,
  COMPACTION_RATIO_PATH,
  COMPACTION_TOKENS_PATH,
  COMPACTION_RECENT_PATH,
  COMPACTION_LONG_TURN_PATH,
  COMPACTION_BLOCK_PATH,
  COMPACTION_REPLAY_HISTORY_PATH,
  COMPACTION_DEFAULTS,
  ASSIGNMENT_REVIEW_PATH,
  MEMORY_ENABLED_PATH,
  MEMORY_LABELS_PATH,
  MEMORY_LABEL_MODES,
  compactionEnabledOf,
  compactionOptionOf,
  assignmentReviewOn,
  memoryLabelsModeOf,
  parseSettings,
} from "./Settings";
import type { MemoryLabelsMode } from "./Settings";
import {
  AUTO_APPROVE_CHOICES,
  AUTO_APPROVE_PATH,
  BROWSER_PROFILE_PATH,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_CONCURRENT,
  LIMIT_FIELDS,
  MAX_ATTEMPTS_PATH,
  MAX_CONCURRENT_PATH,
  MODEL_PATH,
  ON_DENY_CHOICES,
  ON_DENY_PATH,
  REASONING_PATH,
  getIn,
  isDefaultLimit,
  isNoLimit,
  limitOf,
  limitText,
  mergeDicts,
  parseCount,
  parseLimit,
  PERMISSION_MODE_CHOICES,
  PERMISSION_MODE_PATH,
  reasoningChoicesOf,
  sameLimit,
  setIn,
  widensAutoApprove,
  widensPermissionMode,
  withLimit,
} from "./TypeSettings";
import { TRIGGER_MODE } from "@agent-harness/core/operations/Options";
import { DEFAULT_CHOICE } from "./TypeSettings";
import type { ChoiceSpec, Dict, LimitField, LimitState } from "./TypeSettings";


export type Origin = {
  readonly effective: Dict;
  readonly inherited: Dict;
  readonly sources: Readonly<Record<string, string>>;
  readonly typeCode: string;
  readonly canWiden: boolean;
};

const OriginContext = createContext<Origin | null>(null);
export const OriginProvider = OriginContext.Provider;

export type SectionName = "model" | "generation" | "approvals" | "tasks" | "automations" | "compaction" | "memory" | "limits" | "tools" | "browser" | "advanced";



export type SettingsForm = ReturnType<typeof useSettingsForm>;

export function useSettingsForm(stored: Dict | undefined) {
  const start = stored ?? {};
  const [draft, setDraft] = useState<Dict>(start);
  const [advanced, setAdvanced] = useState(() => JSON.stringify(start, null, 2));
  const [advancedError, setAdvancedError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const edit = (next: Dict): void => {
    setDraft(next);
    setAdvanced(JSON.stringify(next, null, 2));
    setAdvancedError(null);
  };
  const report = (name: string) => (error: string | null) =>
    setErrors((now) => {
      if ((now[name] ?? null) === error) {
        return now;
      }
      const { [name]: _gone, ...rest } = now;
      void _gone;
      return error === null ? rest : { ...rest, [name]: error };
    });
  return { draft, setDraft, edit, advanced, setAdvanced, advancedError, setAdvancedError, report, blocked: Object.keys(errors).length > 0 || advancedError !== null };
}


function Section({ title, help, children }: { title: string; help: string; children: ReactNode }) {
  return (
    <SettingsCategory title={title} description={help}>
      <SettingsGroup>{children}</SettingsGroup>
    </SettingsCategory>
  );
}

function Source({ path, draft, edit }: { path: string; draft: Dict; edit: (next: Dict) => void }) {
  const origin = useContext(OriginContext);
  if (origin === null) {
    return null;
  }
  const overridden = getIn(draft, path) !== undefined;
  const from = origin.sources[path];
  const text = overridden ? "Overridden for this session" : from === "type" ? `Inherited from ${origin.typeCode}` : from === "agent" ? "From the bound agent" : from === "session" ? "Inherited (reset, not saved yet)" : "Default";
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs" data-source={overridden ? "session" : (from ?? "code")} data-path={path}>
      <Badge variant={overridden ? "default" : "secondary"}>{text}</Badge>
      {overridden ? (
        <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={() => edit(setIn(draft, path, undefined))}>
          Reset to inherited
        </Button>
      ) : null}
    </span>
  );
}

function MissingProfile({ name }: { name: string }) {
  const list = useBrowserProfileList();
  const missing = missingProfileName(name, list.data);
  return missing === null ? null : (
    <p role="status" data-missing-profile={missing} className="text-xs text-amber-600 dark:text-amber-400">
      Profile "{missing}" does not exist: it adds no restriction
    </p>
  );
}

function LimitRow({ field, state, onChange, onError, source }: { field: LimitField; state: LimitState; onChange: (state: LimitState) => void; onError: (error: string | null) => void; source: ReactNode }) {
  const [text, setText] = useState(limitText(field, state));
  const parsed = parseLimit(field, text);
  const off = isNoLimit(field, state);
  const stateKey = state.kind === "value" ? `value:${state.value}` : state.kind;
  useEffect(() => {
    const typed = parseLimit(field, text);
    if (!typed.ok || !sameLimit(typed.state, state)) {
      setText(limitText(field, state));
      onError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey]);
  const id = `limit-${field.key}`;
  return (
    <SettingsRow
      label={field.label}
      htmlFor={id}
      description={parsed.ok ? field.help : undefined}
      source={source}
      invalid={!parsed.ok}
      below={parsed.ok ? undefined : <FieldError>{parsed.error}</FieldError>}
    >
      <Input
        id={id}
        inputMode="decimal"
        className="w-32"
        aria-label={field.label}
        aria-invalid={!parsed.ok}
        placeholder={off || field.fallback === null ? "Unlimited" : String(field.fallback)}
        disabled={off}
        value={off ? "" : text}
        onChange={(event) => {
          setText(event.target.value);
          const next = parseLimit(field, event.target.value);
          onError(next.ok ? null : next.error);
          if (next.ok) {
            onChange(next.state);
          }
        }}
      />
      <span className="text-xs text-muted-foreground">{field.unit}</span>
      {isDefaultLimit(field, state) ? <DefaultMark /> : null}
      {field.nullable ? (
        <div className="flex items-center gap-2 text-sm">
          <Switch
            aria-label={`No limit on ${field.label.toLowerCase()}`}
            checked={off}
            onCheckedChange={(checked) => {
              onError(null);
              if (checked) {
                setText("");
                onChange({ kind: "none" });
              } else {
                const start = field.fallback ?? field.starter;
                setText(String(start));
                onChange({ kind: "value", value: start });
              }
            }}
          />
          <span aria-hidden>Unlimited</span>
        </div>
      ) : null}
    </SettingsRow>
  );
}

function CountRow({ label, help, value, fallback, onChange, onError, source, required = false }: { label: string; help: string; value: number | undefined;  fallback: number | null; onChange: (value: number | undefined) => void; onError: (error: string | null) => void; source: ReactNode; required?: boolean }) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  const check = (typed: string): ReturnType<typeof parseCount> => (required && typed.trim() === "" ? { ok: false, error: `${label} is required.` } : parseCount(label, typed));
  const parsed = check(text);
  useEffect(() => {
    const typed = parseCount(label, text);
    if (!typed.ok || typed.value !== value) {
      setText(value === undefined ? "" : String(value));
      onError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  useEffect(() => {
    if (!required) return;
    onError(value === undefined ? `${label} is required.` : null);
    return () => onError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, required]);
  return (
    <SettingsRow label={label} htmlFor={`count-${label}`} description={parsed.ok ? help : undefined} source={source} invalid={!parsed.ok} below={parsed.ok ? undefined : <FieldError>{parsed.error}</FieldError>}>
      <Input
        id={`count-${label}`}
        inputMode="numeric"
        className="w-32"
        aria-label={label}
        aria-invalid={!parsed.ok}
        placeholder={fallback === null ? "No cap" : String(fallback)}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          const next = check(event.target.value);
          onError(next.ok ? null : next.error);
          if (next.ok) {
            onChange(next.value);
          }
        }}
      />
      {value === undefined || value === fallback ? <DefaultMark /> : null}
    </SettingsRow>
  );
}

type Choice = ChoiceSpec & { readonly disabled?: boolean };

function Choose({ label, help, value, choices, onChange, source }: { label: string; help: ReactNode; value: string; choices: readonly Choice[]; onChange: (value: string) => void; source: ReactNode }) {
  return (
    <SettingsRow label={label} description={help} source={source}>
      <Select items={Object.fromEntries(choices.map((choice) => [choice.value, choice.isDefault === true ? <>{choice.label}<DefaultMark /></> : choice.label]))} value={value} onValueChange={(next) => onChange(next as string)}>
        <SelectTrigger aria-label={label} className="w-64 max-w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value} disabled={choice.disabled === true}>
              {choice.label}
              {choice.isDefault === true ? <DefaultMark variant="text" /> : null}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingsRow>
  );
}

const TRIGGER_MODE_CHOICES: readonly Choice[] = [
  { value: TRIGGER_MODE.Window, label: "When the model window fills", isDefault: true },
  { value: TRIGGER_MODE.EveryTokens, label: "Every set number of tokens" },
];

const LABEL_WIDTH: Readonly<Record<MemoryLabelsMode, number>> = { off: 0, existing: 1, create: 2 };

function LabelsChoice({ value, onChange, disabled, held, source }: { value: MemoryLabelsMode; onChange: (mode: MemoryLabelsMode) => void; disabled: boolean; held: MemoryLabelsMode | undefined; source: ReactNode }) {
  return (
    <SettingsRow
      label="Labels on facts"
      description={disabled ? "A session may allow fewer labels than its type, not more: only an operator can go further." : "What the model may do with labels."}
      source={source}
      below={
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">Labels on facts</legend>
          {MEMORY_LABEL_MODES.map((choice) => {
            const wider = disabled && held !== undefined && LABEL_WIDTH[choice.value] > LABEL_WIDTH[held];
            return (
              <label key={choice.value} className="flex items-start gap-2 text-sm">
                <input type="radio" name="labels-mode" className="mt-1 accent-primary" value={choice.value} checked={value === choice.value} disabled={wider} onChange={() => onChange(choice.value)} />
                <span className="flex flex-col">
                  <span className="font-medium">{choice.label}</span>
                  <span className="text-xs text-muted-foreground">{choice.help}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
      }
    >
      <Button type="button" variant="outline" size="sm" onClick={() => navigate(withQuery(MEMORY_ROUTE, { tab: "labels" }))}>
        Manage labels
      </Button>
    </SettingsRow>
  );
}


export function SettingsSections({ form, without = [], subject = "this type" }: { form: SettingsForm; without?: readonly SectionName[]; subject?: string }) {
  const origin = useContext(OriginContext);
  const tasksAvailable = useTaskBoardAvailable();
  const offerings = useOfferings();
  const { draft, edit, report } = form;
  const entries = useMemo(() => (offerings.data ?? []).map(entryOf), [offerings.data]);
  const view = origin === null ? draft : mergeDicts(origin.inherited, draft);
  const shown = (name: SectionName): boolean => !without.includes(name);
  const source = (path: string): ReactNode => <Source path={path} draft={draft} edit={edit} />;

  const model = String(getIn(view, MODEL_PATH) ?? "");
  const reasoning = String(getIn(view, REASONING_PATH) ?? "");
  const chosen = entries.find((entry) => entry.address === model);
  const levels = chosen?.efforts ?? [];
  const defaultModel = origin === null ? undefined : getIn(origin.inherited, MODEL_PATH);
  const defaultAddress = typeof defaultModel === "string" && defaultModel !== "" ? defaultModel : resolvedModel("", null, offerings.data ?? []);
  const reasoningChoices = reasoningChoicesOf(reasoning, levels, chosen?.defaultEffort ?? null);
  const autoRename = getIn(view, AUTO_RENAME_PATH) === true;
  const reviewOn = assignmentReviewOn(view);
  const labelsMode = memoryLabelsModeOf(view);
  const memoryOn = getIn(view, MEMORY_ENABLED_PATH) === true;
  const compactionOn = compactionEnabledOf(view);
  const replayHistory = (compactionOptionOf(view, "replay_history") ?? COMPACTION_DEFAULTS.replay_history) === true;
  const compactionMode = String(compactionOptionOf(view, "trigger_mode") ?? COMPACTION_DEFAULTS.trigger_mode);
  const compactionNumber = (field: string): number | undefined => {
    const value = compactionOptionOf(view, field);
    return typeof value === "number" ? value : undefined;
  };
  const compactionRatio = compactionNumber("trigger_ratio");
  const compactionTokens = compactionNumber("trigger_tokens");
  // A session stores only what it sets, so the mode takes the inherited token number with it: the two are checked together.
  const setCompactionMode = (mode: string): void => {
    const next = setIn(draft, COMPACTION_MODE_PATH, mode);
    edit(mode === TRIGGER_MODE.EveryTokens && compactionTokens !== undefined ? setIn(next, COMPACTION_TOKENS_PATH, compactionTokens) : next);
  };
  const sizeRow = (label: string, help: string, field: "recent_tokens" | "long_turn_tokens" | "block_max_tokens", path: string): ReactNode => (
    <CountRow label={label} help={help} value={compactionNumber(field)} fallback={COMPACTION_DEFAULTS[field] ?? null} onChange={(value) => edit(setIn(draft, path, value))} onError={report(field)} source={source(path)} />
  );
  const profile = String(getIn(view, BROWSER_PROFILE_PATH) ?? "");
  const concurrent = getIn(view, MAX_CONCURRENT_PATH);
  const attempts = getIn(view, MAX_ATTEMPTS_PATH);
  const held = origin === null ? undefined : getIn(origin.inherited, AUTO_APPROVE_PATH);
  const heldMode = origin === null ? undefined : getIn(origin.inherited, PERMISSION_MODE_PATH);
  const modeChoices: readonly Choice[] = PERMISSION_MODE_CHOICES.map((choice) => ({ ...choice, disabled: origin !== null && !origin.canWiden && widensPermissionMode(heldMode, choice.value) }));
  const approveChoices: readonly Choice[] = AUTO_APPROVE_CHOICES.map((choice) => ({ ...choice, disabled: origin !== null && !origin.canWiden && widensAutoApprove(held, choice.value) }));

  return (
    <div className="flex flex-col gap-6">
      {shown("model") ? (
        <Section title="Model" help="The model new sessions of this type start on. A session or a single message can still pick another.">
          <>
            <SettingsRow label="Default model" htmlFor="settings-default-model" description="The model of every turn that names none." source={source(MODEL_PATH)}>
              <ModelPicker id="settings-default-model" ariaLabel="Default model" value={model} emptyLabel="The model in effect" {...(defaultAddress === "" ? {} : { defaultAddress })} onChange={(address) => edit(setIn(draft, MODEL_PATH, address === "" ? undefined : address))} />
            </SettingsRow>
            <Choose label="Reasoning level" help="How hard the model thinks before it answers. The levels listed are the ones the chosen model honours." value={reasoning === "" || reasoning === chosen?.defaultEffort ? DEFAULT_CHOICE : reasoning} choices={reasoningChoices} onChange={(value) => edit(setIn(draft, REASONING_PATH, value === DEFAULT_CHOICE ? undefined : value))} source={source(REASONING_PATH)} />
          </>
        </Section>
      ) : null}
      {shown("generation") ? <GenerationSection draft={draft} view={view} inherited={origin === null ? {} : origin.inherited} edit={edit} report={report} source={source} /> : null}

      {shown("approvals") ? (
        <Section title="Approvals" help="Which tool calls run on their own and which wait for your answer.">
          <>
            <Choose
              label="Default approval mode"
              help={origin !== null && !origin.canWiden ? `The mode a new session starts in. A session may ask for more care than ${origin.typeCode}, not less: only an operator can go further. The message box can still change the mode of one session.` : "The mode a new session of this type starts in. The permission button in the message box can still change the mode of one session."}
              value={String(getIn(view, PERMISSION_MODE_PATH) ?? "manual")}
              choices={modeChoices}
              onChange={(value) => edit(setIn(draft, PERMISSION_MODE_PATH, value))}
              source={source(PERMISSION_MODE_PATH)}
            />
            <Choose
              label="Run without asking"
              help={origin !== null && !origin.canWiden ? `A tool above this level asks you first. A session may ask for more care than ${origin.typeCode}, not less: only an operator can go further.` : "A tool above this level asks you first."}
              value={String(getIn(view, AUTO_APPROVE_PATH) ?? "")}
              choices={approveChoices}
              onChange={(value) => edit(setIn(draft, AUTO_APPROVE_PATH, value === "" ? undefined : value))}
              source={source(AUTO_APPROVE_PATH)}
            />
            <Choose label="When you say no" help="What happens to the turn when you deny a call." value={String(getIn(view, ON_DENY_PATH) ?? "")} choices={ON_DENY_CHOICES} onChange={(value) => edit(setIn(draft, ON_DENY_PATH, value === "" ? undefined : value))} source={source(ON_DENY_PATH)} />
          </>
        </Section>
      ) : null}

      {shown("tasks") && tasksAvailable ? (
        <Section title="Tasks" help={`How the tasks that subagents of ${subject} finish are checked.`}>
          <>
            <SettingsRow label="Review finished tasks with a reviewer" description="When a subagent finishes a task, a reviewer agent checks it before the task closes. Off: the task waits for you." source={source(ASSIGNMENT_REVIEW_PATH)}>
              <Switch aria-label="Review finished tasks with a reviewer" checked={reviewOn} onCheckedChange={(checked) => edit(setIn(draft, ASSIGNMENT_REVIEW_PATH, checked ? AssignmentReviewMode.Reviewer : AssignmentReviewMode.Off))} />
            </SettingsRow>
          </>
        </Section>
      ) : null}

      {shown("automations") ? (
        <Section title="Automations" help={`What the engine does for ${subject} without being asked, apart from memory.`}>
          <>
            <SettingsRow label="Rename sessions automatically" description="After its first turn, the model titles a session you have not named. A title you set is never replaced." source={source(AUTO_RENAME_PATH)}>
              <Switch aria-label="Rename sessions automatically" checked={autoRename} onCheckedChange={(checked) => edit(setIn(draft, AUTO_RENAME_PATH, checked))} />
            </SettingsRow>
          </>
        </Section>
      ) : null}

      {shown("compaction") ? (
        <Section title="Compaction" help={`Keeps ${subject} inside the model's context window. Old history becomes one compact block before the model input gets too large. The model and prompt are set below.`}>
          <>
            <SettingsRow label="Compact context automatically" description="On by default. Only this switch turns compaction off." source={source(COMPACTION_ENABLED_PATH)}>
              <Switch aria-label="Compact context automatically" checked={compactionOn} onCheckedChange={(checked) => edit(setIn(draft, COMPACTION_ENABLED_PATH, checked))} />
            </SettingsRow>
            <SettingsRow label="Replay history to external harnesses" description="Off by default. Also replays history when a new external session starts without a harness switch. Switching harnesses and recovering a missing native session always hand off the context that target has not seen." source={source(COMPACTION_REPLAY_HISTORY_PATH)}>
              <Switch aria-label="Replay history to external harnesses" checked={replayHistory} onCheckedChange={(checked) => edit(setIn(draft, COMPACTION_REPLAY_HISTORY_PATH, checked))} />
            </SettingsRow>
            <Choose label="Compaction trigger" help="What starts a compaction." value={compactionMode} choices={TRIGGER_MODE_CHOICES} onChange={setCompactionMode} source={source(COMPACTION_MODE_PATH)} />
            {compactionMode === TRIGGER_MODE.EveryTokens ? (
              <CountRow required label="Compact every (tokens)" help="Compacts when the model input is over this size, or earlier if the model's window needs it." value={compactionTokens} fallback={null} onChange={(value) => edit(setIn(draft, COMPACTION_TOKENS_PATH, value))} onError={report("compactionTokens")} source={source(COMPACTION_TOKENS_PATH)} />
            ) : (
              <CountRow label="Compact at (% of window)" help="Use 30 to 95% of the model's input limit. Room for the reply is kept apart." value={compactionRatio === undefined ? undefined : Math.round(compactionRatio * 100)} fallback={Math.round((COMPACTION_DEFAULTS.trigger_ratio ?? 0) * 100)} onChange={(value) => { if (value !== undefined && (value < 30 || value > 95)) { report("compactionRatio")("Use a value from 30 to 95."); return; } edit(setIn(draft, COMPACTION_RATIO_PATH, value === undefined ? undefined : value / 100)); }} onError={report("compactionRatio")} source={source(COMPACTION_RATIO_PATH)} />
            )}
            {sizeRow("Recent content kept (tokens)", "The newest content, kept as it is.", "recent_tokens", COMPACTION_RECENT_PATH)}
            {sizeRow("Long turn (tokens)", "A turn over this size gets its own summary.", "long_turn_tokens", COMPACTION_LONG_TURN_PATH)}
            {sizeRow("Compact block limit (tokens)", "The largest block that replaces old history.", "block_max_tokens", COMPACTION_BLOCK_PATH)}
          </>
        </Section>
      ) : null}

      {shown("memory") ? (
        <Section title="Memory" help={`What ${subject} keeps from a conversation, and how the facts are labelled.`}>
          <>
            <SettingsRow label="Remember facts" description="The model keeps facts from the conversation, and recalls them in later sessions." source={source(MEMORY_ENABLED_PATH)}>
              <Switch aria-label="Remember facts" checked={memoryOn} onCheckedChange={(checked) => edit(setIn(draft, MEMORY_ENABLED_PATH, checked))} />
            </SettingsRow>
            <LabelsChoice
              value={labelsMode}
              onChange={(mode) => edit(setIn(draft, MEMORY_LABELS_PATH, mode))}
              disabled={origin !== null && !origin.canWiden}
              source={source(MEMORY_LABELS_PATH)}
              held={origin === null ? undefined : memoryLabelsModeOf(origin.inherited)}
            />
          </>
        </Section>
      ) : null}

      {shown("limits") ? (
        <Section title="Limits" help={`What one turn of ${subject} may spend before it stops. A turn that runs into a limit ends and says which one. Where a limit is left blank the engine's default applies.`}>
          <>
            {LIMIT_FIELDS.map((field) => (
              <LimitRow key={field.key} field={field} state={limitOf(view, field.key)} onChange={(state) => edit(withLimit(draft, field.key, state))} onError={report(field.key)} source={source(`agent.budget.${field.key}`)} />
            ))}
          </>
        </Section>
      ) : null}

      {shown("tools") ? (
        <Section title="Tools" help="How the loop runs the tools it is given.">
          <>
            <CountRow label="Calls at once" help="How many tool calls of one turn run at the same time." value={typeof concurrent === "number" ? concurrent : undefined} fallback={DEFAULT_MAX_CONCURRENT} onChange={(value) => edit(setIn(draft, MAX_CONCURRENT_PATH, value))} onError={report("maxConcurrent")} source={source(MAX_CONCURRENT_PATH)} />
            <CountRow label="Tries per call" help="A tool call and the repairs asked for it." value={typeof attempts === "number" ? attempts : undefined} fallback={DEFAULT_MAX_ATTEMPTS} onChange={(value) => edit(setIn(draft, MAX_ATTEMPTS_PATH, value))} onError={report("maxAttempts")} source={source(MAX_ATTEMPTS_PATH)} />
          </>
        </Section>
      ) : null}

      {shown("browser") ? (
        <Section title="Browser access" help={`Which sites the browser of ${subject} may open.`}>
          <>
            <SettingsRow label="Browser profile" htmlFor="settings-browser-profile" description="A named allow or deny list of sites. Left empty, any public site may be opened." source={source(BROWSER_PROFILE_PATH)}>
              <div className="flex flex-col gap-1.5">
                <EntityPicker allowUnknown clearLabel="No profile" kind="browser_profiles" id="settings-browser-profile" ariaLabel="Browser profile" placeholder="No profile" value={profile === "" ? null : profile} onChange={(name) => edit(setIn(draft, BROWSER_PROFILE_PATH, name === "" ? undefined : name))} />
                <MissingProfile name={profile} />
              </div>
            </SettingsRow>
          </>
        </Section>
      ) : null}

      {shown("advanced") ? (
        <Disclosure bordered icon={BracesIcon} title="Advanced (JSON)" data-slot="advanced">
          <p className="mt-2 mb-3 text-xs text-muted-foreground">
            {origin === null ? "The whole document this type stores, including settings the sections above do not show." : "The settings this session overrides, as stored: only what it sets, and settings the sections above do not show. Anything left out is inherited."}{" "}
            What you change here shows in the sections, and the other way round.
          </p>
          <Field data-invalid={form.advancedError !== null}>
            <FieldLabel htmlFor="settings-json">Settings (JSON)</FieldLabel>
            <Textarea
              id="settings-json"
              aria-label="Settings"
              rows={10}
              className="font-mono"
              spellCheck={false}
              aria-invalid={form.advancedError !== null}
              value={form.advanced}
              onChange={(event) => {
                form.setAdvanced(event.target.value);
                const parsed = parseSettings(event.target.value);
                if (parsed.ok) {
                  form.setDraft(parsed.value);
                  form.setAdvancedError(null);
                } else {
                  form.setAdvancedError(parsed.error);
                }
              }}
            />
            {form.advancedError === null ? null : <FieldError>{form.advancedError}</FieldError>}
          </Field>
        </Disclosure>
      ) : null}
    </div>
  );
}
