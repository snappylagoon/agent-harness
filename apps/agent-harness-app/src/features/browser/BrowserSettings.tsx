import {Settings2Icon} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Popover,PopoverTrigger,PopoverContent,PopoverTitle} from "@/components/ui/popover";
import {BROWSER_SEARCH,BrowserSearch} from "./WebAddress";
export function BrowserSettings({search,onSearch}:{search:BrowserSearch;onSearch:(search:BrowserSearch)=>void}){
 return <Popover><PopoverTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label="Browser settings"/>}><Settings2Icon/></PopoverTrigger><PopoverContent><PopoverTitle>Browser settings</PopoverTitle><label className="flex items-center justify-between gap-3 text-sm">Search engine<select aria-label="Search engine" value={search} onChange={event=>onSearch(event.target.value===BrowserSearch.Google?BrowserSearch.Google:BrowserSearch.Brave)}>{Object.entries(BROWSER_SEARCH).map(([id,value])=><option key={id} value={id}>{value.label}</option>)}</select></label><p className="text-xs text-muted-foreground">Search choice is saved for this workspace. Rendering uses Microsoft WebView2.</p></PopoverContent></Popover>;
}
