import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { navigate } from "../../router/Router";
import { LayoutScopeKind } from "../layout/Constants";
import { workspacePath } from "../navigation/Routes";
import { NewProjectForm } from "../settings/ProjectsTab";

// The modal behind the sidebar's "New project" button: the same form as the Projects tab of the settings. The project it makes becomes the current one.

export function NewProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>A project has a folder of its own and keeps one or many repos. Linked folders stay where they are.</DialogDescription>
        </DialogHeader>
        <NewProjectForm
          onCreated={(project) => {
            navigate(workspacePath({ kind: LayoutScopeKind.Project, id: project.id }));
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
