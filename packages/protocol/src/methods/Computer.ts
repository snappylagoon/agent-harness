import { z } from "zod";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { ComputerActionPhase, ComputerActionReceiptWireSchema, ComputerControllerRequestWireSchema } from "../ComputerAutomation";

/** The routes of the app's computer controller: the one home of the route words (docs/COMPUTER.md). The app drains queued actions through them; there is no native bridge. */
export const COMPUTER_ROUTES = {
  controller: `${HARNESS_PREFIX}/computer/controller`,
  controllerUnbind: `${HARNESS_PREFIX}/computer/controller/unbind`,
  pending: `${HARNESS_PREFIX}/computer/actions/pending`,
  claim: `${HARNESS_PREFIX}/computer/actions/{action_id}/claim`,
  receipt: `${HARNESS_PREFIX}/computer/actions/{action_id}/receipt`,
} as const;

const id = z.string().min(1).max(256);
const reference = { controller_instance_id: id, controller_epoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) };
const empty = z.strictObject({});
const common = { transport: "rest", hostStatus: "EXISTS", scope: Scope.ComputerControl } as const;

export const computer = methodsOf([
  defineMethod({ ...common, method: "computer.controller.bind", rest: { verb: "POST", route: COMPUTER_ROUTES.controller, status: 200 }, host: "bindComputerController", summary: "Bind the app's native computer controller; queued actions are issued to this reference only", params: z.strictObject(reference), result: empty, errors: ["automation_resource_not_found", "version_conflict"], idempotent: true }),
  defineMethod({ ...common, method: "computer.controller.unbind", rest: { verb: "POST", route: COMPUTER_ROUTES.controllerUnbind, status: 200 }, host: "unbindComputerController", summary: "Unbind the native computer controller; later claims and receipts are refused", params: empty, result: empty, errors: ["automation_resource_not_found"], idempotent: true }),
  defineMethod({ ...common, method: "computer.actions.pending", rest: { verb: "GET", route: COMPUTER_ROUTES.pending, status: 200 }, host: "pendingComputerActions", summary: "Reconcile bounded queued computer action IDs of this session for the bound controller; claims and authority stay private", params: z.strictObject({ session_id: id, limit: z.coerce.number().int().min(1).max(50).optional() }), result: z.object({ items: z.array(z.strictObject({ action_id: id, state: z.literal(ComputerActionPhase.Queued) })).max(50) }), errors: ["session_not_found", "automation_resource_not_found", "invalid_input"], idempotent: true }),
  defineMethod({ ...common, method: "computer.actions.claim", rest: { verb: "POST", route: COMPUTER_ROUTES.claim, status: 200 }, host: "claimComputerAction", summary: "Claim one queued computer action for the bound controller; answers the request, or null when it is not claimable", params: z.strictObject({ action_id: id, ...reference }), result: ComputerControllerRequestWireSchema.nullable(), errors: ["automation_resource_not_found", "invalid_input", "version_conflict"], idempotent: false }),
  defineMethod({ ...common, method: "computer.actions.receipt", rest: { verb: "POST", route: COMPUTER_ROUTES.receipt, status: 200 }, host: "submitComputerReceipt", summary: "Post the receipt of a claimed computer action; one receipt per action, a different one is refused", params: z.strictObject({ action_id: id, receipt: ComputerActionReceiptWireSchema }), result: empty, errors: ["automation_resource_not_found", "invalid_input", "version_conflict"], idempotent: false }),
]);
