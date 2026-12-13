import base from "../../../apps/agent-harness-app/vite.config";
import { fileURLToPath } from "node:url";
export default { ...base, root:fileURLToPath(new URL(".",import.meta.url)), base:"./", resolve:{...base.resolve,alias:{...(base.resolve as any).alias,"@tauri-apps/api":fileURLToPath(new URL("../../../apps/agent-harness-app/node_modules/@tauri-apps/api",import.meta.url))}}, build:{target:"es2022",outDir:fileURLToPath(new URL("./assets/gen",import.meta.url)),emptyOutDir:true,rolldownOptions:{input:fileURLToPath(new URL("G2.html",import.meta.url))}} };
