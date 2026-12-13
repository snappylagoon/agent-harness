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
