// These persisted stops are not lost work. Neither a worker restart nor a
// retry request should implicitly authorize another provider invocation.
export function requiresManualReview(run: { errorCode: string | null }) {
  return run.errorCode === "codex_policy_blocked" ||
    run.errorCode === "codex_outcome_unknown" ||
    run.errorCode === "codex_timeout" ||
    run.errorCode === "cancelled";
}
