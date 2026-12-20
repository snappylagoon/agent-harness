import { Settings2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent, PopoverTitle } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { BROWSER_SEARCH, BrowserSearch } from "./WebAddress";

export function BrowserSettings({ search, onSearch }: { search: BrowserSearch; onSearch: (search: BrowserSearch) => void }) {
  return (
    <Popover>
      <PopoverTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label="Browser settings" />}><Settings2Icon /></PopoverTrigger>
      <PopoverContent>
        <PopoverTitle>Browser settings</PopoverTitle>
        <div className="flex items-center justify-between gap-3 text-sm">
          Search engine
          <Select value={search} onValueChange={(value) => {
            if (value === BrowserSearch.Google || value === BrowserSearch.Brave) onSearch(value);
          }}>
            <SelectTrigger aria-label="Search engine">{BROWSER_SEARCH[search].label}</SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              {Object.entries(BROWSER_SEARCH).map(([id, value]) => <SelectItem key={id} value={id}>{value.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">Search choice is saved for this workspace. Rendering uses Microsoft WebView2.</p>
      </PopoverContent>
    </Popover>
  );
}
