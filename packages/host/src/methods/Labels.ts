import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { LabelService } from "@agent-harness/sessions/services";
import type { LabelContext, LabelCreateInput, LabelUpdateInput, LabelAssignmentsInput, LabelAssignmentsSetInput, LabelCategoryIdentity, LabelCategoryCreateInput, LabelCategoryRenameInput } from "@agent-harness/sessions/services";
import type { IHost } from "../Host";

type LabelsHost = Pick<IHost, "kernel" | "tenant" | "withEnv">;
function run<T>(host: LabelsHost, work: (service: LabelService) => Promise<T>): Promise<T> {
  return host.withEnv(env => work(new LabelService({ uow: env.uow, tenant: host.tenant, access: liveAccess(host.kernel.root) })));
}
export const hostListLabels = (host: LabelsHost, input: LabelContext) => run(host, service => service.list(input));
export const hostCreateLabel = (host: LabelsHost, input: LabelCreateInput) => run(host, service => service.create(input));
export const hostUpdateLabel = (host: LabelsHost, input: LabelUpdateInput) => run(host, service => service.update(input));
export const hostDeleteLabel = (host: LabelsHost, input: LabelContext & { readonly labelId: string }) => run(host, service => service.delete(input));
export const hostListLabelAssignments = (host: LabelsHost, input: LabelAssignmentsInput) => run(host, service => service.listAssignments(input));
export const hostSetLabelAssignments = (host: LabelsHost, input: LabelAssignmentsSetInput) => run(host, service => service.setAssignments(input));
export const hostCreateLabelCategory = (host: LabelsHost, input: LabelCategoryCreateInput) => run(host, service => service.createCategory(input));
export const hostRenameLabelCategory = (host: LabelsHost, input: LabelCategoryRenameInput) => run(host, service => service.renameCategory(input));
export const hostDeleteLabelCategory = (host: LabelsHost, input: LabelCategoryIdentity) => run(host, service => service.deleteCategory(input));
