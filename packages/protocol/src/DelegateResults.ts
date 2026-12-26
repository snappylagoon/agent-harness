/** Compatibility exports; both parsers accept current and stored legacy blocks. */
export {
  ASSIGNMENT_SUMMARY_CHARS as DELEGATE_SUMMARY_CHARS,
  parseAssignmentResults as parseDelegateResults,
  isBackgroundJobHandle,
  parseJobHandle,
} from "./AssignmentResults";
