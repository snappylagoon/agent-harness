import { table, text, integer, json, uniqueIndex } from "./Columns";
export const SelfEditJobEntity = table("SelfEditJob", "self_edit_jobs", {
  jobId: text("job_id", { primary: true }), tenant: text("tenant"), sessionId: text("session_id"),
  callerId: text("caller_id"), requestId: text("request_id"), revision: integer("revision"), job: json("job"),
}, { uniques: [uniqueIndex("ux_self_edit_jobs_request", ["tenant", "callerId", "requestId"])],
  indexes: [{ name: "ix_self_edit_jobs_session", properties: ["tenant", "sessionId"] }] });
