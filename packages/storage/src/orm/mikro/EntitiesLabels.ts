import { table, text, nullableText, uniqueIndex } from "./Columns";

export const LabelEntity = table("Label", "labels", {
  id: text("id", { primary: true }),
  tenant: text("tenant"),
  projectId: text("project_id"),
  ownerId: text("owner_id"),
  name: text("name"),
  color: nullableText("color"),
  categoryId: nullableText("category_id"),
}, { uniques: [uniqueIndex("ux_labels_scope_name", ["tenant", "projectId", "ownerId", "name"])] });

export const LabelAssignmentEntity = table("LabelAssignment", "label_assignments", {
  tenant: text("tenant", { primary: true }),
  projectId: text("project_id", { primary: true }),
  ownerId: text("owner_id", { primary: true }),
  targetKind: text("target_kind", { primary: true }),
  targetId: text("target_id", { primary: true }),
  labelId: text("label_id", { primary: true }),
});

export const LabelCategoryEntity = table("LabelCategory", "label_categories", {
  id: text("id", { primary: true }),
  tenant: text("tenant"),
  projectId: text("project_id"),
  ownerId: text("owner_id"),
  name: text("name"),
}, { uniques: [uniqueIndex("ux_label_categories_scope_name", ["tenant", "projectId", "ownerId", "name"])] });

export const LABELS_ENTITIES = [LabelEntity, LabelAssignmentEntity, LabelCategoryEntity];
export const LABELS_ENTITY_OF_RECORD = {
  Label: { entity: LabelEntity, fields: ["id", "tenant", "projectId", "ownerId", "name", "color", "categoryId"] },
  LabelCategory: { entity: LabelCategoryEntity, fields: ["id", "tenant", "projectId", "ownerId", "name"] },
  LabelAssignment: { entity: LabelAssignmentEntity, fields: ["tenant", "projectId", "ownerId", "targetKind", "targetId", "labelId"] },
};
