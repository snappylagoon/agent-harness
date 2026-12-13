import { PanelBody, TabStrip } from "./Blocks";
import { bind } from "./Narrow";
import type { Bindings, ScreenEntry, Section } from "./Narrow";

// A screen entry's body: its sections laid out as the entry says (`stack`: one under the other, `columns`: side by side, `tabs`: one at a time).
// The title is the page's (PanelScreen draws it); a section's own title is a heading over its blocks.

function SectionView({ section, given }: { section: Section; given: Bindings }) {
  return (
    <section data-ui-section={section.title ?? ""} className="flex min-w-0 flex-col gap-3">
      {section.title === null ? null : <h3 className="text-base font-medium">{bind(section.title, given)}</h3>}
      <PanelBody blocks={section.blocks} given={given} />
    </section>
  );
}

export function ScreenBody({ entry, given }: { entry: ScreenEntry; given: Bindings }) {
  if (entry.layout === "tabs") {
    return (
      <div data-ui-screen="tabs">
        <TabStrip titles={entry.sections.map((section, index) => (section.title === null ? `Tab ${index + 1}` : bind(section.title, given)))}>
          {entry.sections.map((section, index) => (
            <PanelBody key={index} blocks={section.blocks} given={given} />
          ))}
        </TabStrip>
      </div>
    );
  }
  return (
    <div data-ui-screen={entry.layout} className={entry.layout === "columns" ? "grid gap-6 md:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]" : "flex flex-col gap-6"}>
      {entry.sections.map((section, index) => (
        <SectionView key={index} section={section} given={given} />
      ))}
    </div>
  );
}
