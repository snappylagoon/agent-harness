import { ArrowLeftIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

import { SkillViewer, SkillViewerLayout } from "../../features/skills/SkillViewer";
import { useIsOperator } from "../../features/settings/SettingsSidebar";
import { settingsAddress } from "../../features/settings/SettingsNav";
import { Link, navigate } from "../../router/Router";

/** One skill on its own page: the shared viewer, with its editor on for an operator. */
export function SkillScreen({ name }: { readonly name: string }) {
  const operator = useIsOperator();
  return (
    <section aria-label={`Skill ${name}`} className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-4 overflow-auto px-6 py-6">
      <div className="flex items-center gap-3">
        <Button render={<Link to={settingsAddress("skills")} />} variant="ghost" size="xs" className="-ml-2">
          <ArrowLeftIcon aria-hidden="true" data-icon="inline-start" />
          Skills
        </Button>
        <h1 className="font-mono text-lg font-medium">{name}</h1>
      </div>
      <SkillViewer
        name={name}
        layout={SkillViewerLayout.Page}
        canEdit={operator}
        onRenamed={(next) => navigate(`/skills/${encodeURIComponent(next)}`, { replace: true })}
      />
    </section>
  );
}
