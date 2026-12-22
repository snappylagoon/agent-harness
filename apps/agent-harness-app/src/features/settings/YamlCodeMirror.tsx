import { EditorCore } from "../editor/EditorCore";
import { pageTheme } from "../editor/Extensions";
import { yamlProfile } from "../editor/Profiles";

const PROFILE = yamlProfile();
const EXTRAS = [pageTheme()];

/** The CodeMirror box of the YAML editor; `YamlEditor` loads it on demand so CodeMirror stays out of the first bundle. */
export default function YamlCodeMirror({ value, onChange, invalid }: { readonly value: string; readonly onChange: (value: string) => void; readonly invalid: boolean }) {
  return <EditorCore value={value} onChange={onChange} profile={PROFILE} extras={EXTRAS} attributes={{ "aria-label": "Settings (YAML)", "aria-invalid": String(invalid), spellcheck: "false" }} />;
}
