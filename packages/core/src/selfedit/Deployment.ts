/** Installed deployment identity comes only from the retained native directory handle. */
export const SELF_EDIT_DEPLOYMENT_ID_PREFIX = "deployment:";
export function selfEditDeploymentId(deploymentFileId: string): string {
  if (!/^[a-f0-9]{48}$/.test(deploymentFileId)) throw new Error("self_edit_deployment_identity_invalid");
  return SELF_EDIT_DEPLOYMENT_ID_PREFIX + deploymentFileId;
}
