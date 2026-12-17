import type {BrowserClip} from "./Contract";

/** Native children do not participate in CSS overflow. Project the owning surface's inner border curve into shell coordinates. */
export function browserClip(element:HTMLElement):BrowserClip|undefined {
 const owner=element.closest<HTMLElement>(".main-surface");if(!owner)return;
 const rect=owner.getBoundingClientRect(),style=getComputedStyle(owner);
 const edge=(value:string)=>parseFloat(value)||0;
 const left=edge(style.borderLeftWidth),right=edge(style.borderRightWidth),top=edge(style.borderTopWidth),bottom=edge(style.borderBottomWidth);
 const radius=(value:string):[number,number]=>{const parts=value.split(/\s+/);const length=(value:string,size:number)=>value.endsWith("%")?edge(value)*size/100:edge(value);return[length(parts[0]!,rect.width),length(parts[1]??parts[0]!,rect.height)];};
 const outer=[style.borderTopLeftRadius,style.borderTopRightRadius,style.borderBottomRightRadius,style.borderBottomLeftRadius].map(radius);
 // CSS reduces all radii together when neighboring corners would overlap.
 const factor=Math.min(1,rect.width/(outer[0]![0]+outer[1]![0]||1),rect.width/(outer[3]![0]+outer[2]![0]||1),rect.height/(outer[0]![1]+outer[3]![1]||1),rect.height/(outer[1]![1]+outer[2]![1]||1));
 const borders=[[left,top],[right,top],[right,bottom],[left,bottom]];
 return{x:rect.x+left,y:rect.y+top,width:Math.max(0,rect.width-left-right),height:Math.max(0,rect.height-top-bottom),radii:outer.map(([x,y],index)=>[Math.max(0,x*factor-borders[index]![0]!),Math.max(0,y*factor-borders[index]![1]!)] as const)};
}

// A style change that only moves a width (the sidebar drag writes `--sidebar-width` and `width` on ancestors every frame) is no reason to measure: the pane's own
// ResizeObserver reports the size change that follows. Any other change (display, visibility, transform, position ...) is.
const SIZE_ONLY_PROPERTY = /^(--[\w-]*(width|height)|(min-|max-)?(width|height)|flex(-basis)?)$/;
function declarations(style: string | null): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of (style ?? "").split(";")) {
    const at = part.indexOf(":");
    if (at > 0) map.set(part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim());
  }
  return map;
}
/** Whether a change of the `style` attribute from `before` to `after` changes anything besides size properties. */
export function styleChangeMatters(before: string | null, after: string | null): boolean {
  const was = declarations(before);
  const now = declarations(after);
  for (const name of new Set([...was.keys(), ...now.keys()])) {
    if (was.get(name) !== now.get(name) && !SIZE_ONLY_PROPERTY.test(name)) return true;
  }
  return false;
}

/** Whether a batch of attribute mutations (read with `attributeOldValue`) needs a new measure. A class change always does. */
export function mutationsMatter(records: readonly Pick<MutationRecord, "attributeName" | "oldValue" | "target">[]): boolean {
  return records.some((record) => record.attributeName !== "style" || styleChangeMatters(record.oldValue, (record.target as Element).getAttribute("style")));
}
