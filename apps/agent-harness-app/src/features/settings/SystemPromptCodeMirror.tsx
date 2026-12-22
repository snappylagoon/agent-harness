import { EditorCore } from "../editor/EditorCore";
import { pageTheme } from "../editor/Extensions";
import { markdownProfile } from "../editor/Profiles";

const PROFILE = markdownProfile();
const EXTRAS = [pageTheme()];

/** The CodeMirror box of the system prompt editor; `SystemPromptEditor` loads it on demand so CodeMirror stays out of the first bundle. */
export default function SystemPromptCodeMirror({ value, onChange, label }: { readonly value: string; readonly onChange: (value: string) => void; readonly label: string }) {
  return <EditorCore value={value} onChange={onChange} profile={PROFILE} extras={EXTRAS} attributes={{ "aria-label": label, spellcheck: "false" }} />;
}
