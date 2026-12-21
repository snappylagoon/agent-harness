import { z } from "zod";
import { LabelTargetKind } from "../Labels";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id } from "../wire/Primitives";

const scope = { project_id: Id.optional() };
const identity = { ...scope, label_id: Id };
const target = { ...scope, target_kind: z.enum(LabelTargetKind) };
const name = z.string().trim().min(1).max(50);
const color = z.string().regex(/^#[0-9a-f]{6}$/i).nullable();
const category = z.object({ id: Id, name });
const categoryId = Id.nullable().optional();
const categoryIdentity = { ...scope, category_id: Id };
const label = z.object({ id: Id, name, color, category_id: Id.optional() });
const ok = z.object({ ok: z.literal(true) });
const common = { transport: "rest", host: "NEW", hostStatus: "NEW", errors: ["label_conflict", "invalid_input", "label_not_found", "project_not_found", "project_forbidden"] } as const;

export const labels = methodsOf([
  defineMethod({
    ...common, method: "labels.list", summary: "Reusable labels in the caller's personal scope or a project",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/labels`, status: 200 },
    params: z.strictObject(scope), result: z.object({ items: z.array(label), categories: z.array(category).optional() }), scope: Scope.SessionsRead, idempotent: true,
  }),
  defineMethod({
    ...common, method: "labels.create", summary: "Create a reusable label; names are trimmed and lower case, unique within scope",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/labels`, status: 201 },
    params: z.strictObject({ ...scope, name, color: color.optional(), category_id: categoryId }), result: z.object({ label }), scope: Scope.SessionsWrite, idempotent: false,
  }),
  defineMethod({
    ...common, method: "labels.update", summary: "Rename, recolor or categorize a label while preserving its assignments",
    rest: { verb: "PATCH", route: `${HARNESS_PREFIX}/labels/{label_id}`, status: 200 },
    params: z.strictObject({ ...identity, name: name.optional(), color: color.optional(), category_id: categoryId }), result: z.object({ label }), scope: Scope.SessionsWrite, idempotent: true,
  }),
  defineMethod({
    ...common, method: "labels.categories.create", summary: "Create a label category within the selected scope",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/labels/categories`, status: 201 },
    params: z.strictObject({ ...scope, name }), result: z.object({ category }), scope: Scope.SessionsWrite, idempotent: false,
  }),
  defineMethod({
    ...common, method: "labels.categories.rename", summary: "Rename a label category",
    rest: { verb: "PATCH", route: `${HARNESS_PREFIX}/labels/categories/{category_id}`, status: 200 },
    params: z.strictObject({ ...categoryIdentity, name }), result: z.object({ category }), scope: Scope.SessionsWrite, idempotent: true,
  }),
  defineMethod({
    ...common, method: "labels.categories.delete", summary: "Delete a label category and move its labels to Uncategorized",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/labels/categories/{category_id}`, status: 200 },
    params: z.strictObject(categoryIdentity), result: ok, scope: Scope.SessionsWrite, idempotent: false,
  }),
  defineMethod({
    ...common, method: "labels.delete", summary: "Delete a label and its assignments within scope",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/labels/{label_id}`, status: 200 },
    params: z.strictObject(identity), result: ok, scope: Scope.SessionsWrite, idempotent: false,
  }),
  defineMethod({
    ...common, method: "labels.assignments.list", summary: "Label assignments for one target kind within scope",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/labels/assignments`, status: 200 },
    params: z.strictObject(target), result: z.object({ items: z.array(z.object({ target_id: Id, label_id: Id })) }), scope: Scope.SessionsRead, idempotent: true,
  }),
  defineMethod({
    ...common, errors: [...common.errors, "issue_not_found", "issue_conflict"], method: "labels.assignments.set", summary: "Replace one target's label IDs; issue targets require a project, catalogue targets use personal scope",
    rest: { verb: "PUT", route: `${HARNESS_PREFIX}/labels/assignments`, status: 200 },
    params: z.strictObject({ ...target, target_id: z.string().min(1).max(500), label_ids: z.array(Id).max(20) }), result: ok, scope: Scope.SessionsWrite, idempotent: true,
  }),
]);
