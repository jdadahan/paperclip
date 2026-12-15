# Codex stop and recovery on the existing Paperclip branch

Scope is the PR #4 candidate for djmxr #104, #127, #115 and #124. Do not activate a worker, wake, timer or paid invocation with this runbook. No database migration.

## Evidence and decision

A clean CLI exit requires a completed Codex turn. Assistant text cannot supply that event. A completed turn alone still cannot authorize issue closure. Check scoped diff, tests, head SHA, CI, independent QA and final approval separately. GitHub owns code and checks. Paperclip owns the execution record. Agent Studio's existing draft is a read model.

The adapter looks for known denials in provider error events and stderr. Detection depends on the provider format. Unknown nonzero failures also require review unless the existing bounded transient classifier or stale-session recovery applies. A detected refusal takes priority over both. This is not a universal policy detector.

## Stop

1. Use the existing authorized pause control to prevent fresh work. Select the correct company, agent, issue and active run ID in Paperclip. Cancel that run. Verify the process ended on the actual execution target and the issue execution lock cleared. A local client exit cannot prove a remote exit.
2. Check the run status, error code, event timestamps, current and deferred wakes, workspace lease, latest Git SHA and any open PR. Preserve redacted evidence privately. Keep the transport stopped if the remote outcome is uncertain. Never publish raw stdout, stderr or credentials.
3. The controller suppresses recovery of cancelled runs with error code `cancelled`, including agent pauses, and runs with `codex_policy_blocked`, `codex_timeout` or `codex_outcome_unknown`. Deferred requests remain pending. The guard is per run and latest-run reconciliation. It cannot prevent unrelated new wakes, already running work or a concurrent finalization race. A skipped recovery does not change the issue's business status.

## Resume

Reconcile the latest run, checkpoint, dirty files, active leases, queued requests, budget and branch head first. Preserve concurrent changes. Reuse the verified workspace and session only on a matching execution target. Do not replay ambiguous writes. On denial, stop until the provider restriction is resolved through an authorized process. On timeout or transport loss, verify no work remains active. Require explicit approval before resuming the existing issue. Check for a single new run and a single patch. Keep autonomous dispatch off.

## Cost evidence

Join the run ID, company, agent, issue context, timestamps and scheduled retry attempt with usageJson and the cost ledger. resultJson.cliAttempts counts CLI invocations, including stale-session fallback. It does not measure internal model calls. providerCalls is null and costStatus is unavailable. Missing usage or zero ledger increments cannot establish zero spend. No new spend is authorized. Atomic pre-call reservations and reconciliation remain open.

## Rollback

Keep dispatch off. In a clean isolated worktree at the reviewed revision, revert only this commit with git revert --no-commit and verify the staged diff. At the isolated original head, git write-tree should equal the parent tree. With intervening edits, review conflicts individually and preserve unrelated commits. Run the same tests before requesting review. Do not force push, merge, deploy or erase execution history. Reverting the guard reopens automatic retry risk.

## Local regression

Use the locked workspace dependencies, built SDK, native SQLite and embedded PostgreSQL on a Linux test host with normal child reaping. From the repository root run

```sh
PAPERCLIP_REQUIRE_POSTGRES_TESTS=true pnpm exec vitest run --maxWorkers=2 --minWorkers=1 heartbeat-process-recovery.test.ts heartbeat-retry-scheduling.test.ts codex-local-execute.test.ts codex-local-adapter.test.ts run-admission.test.ts packages/adapters/codex-local packages/adapter-utils
```

Check for skipped database suites. These tests use local child processes, test adapters and temporary databases. They do not certify a hosted CTO dispatch, remote cancellation, production recovery or paid usage.

## Evidence from 12 December 2026

Operator session in Codex Cloud, code revision f61e5b684e7c3a7aed41f6821cade734db3f2405. The 24 focused files passed 277/277 with no skips, including 58 process recovery, 19 retry scheduling, 17 admission, 33 Codex adapter and 131 adapter-utils tests. The remaining 19 tests exercise the server's Codex integration. TypeScript passed for the Codex adapter and server after building shared and plugin SDK.

The initial sandbox denied local PostgreSQL sockets and did not capture child stdout. Cloud test execution with temporary PostgreSQL passed the new tests. One existing descendant-exit assertion initially failed with unreaped children under PID 1. The final run used a Linux child subreaper parent for the suite, with no test assertion changed or skipped. The stop test started a live Node process, cancelled twice, verified PID exit and lock release, then checked for duplicate work after reconciliation. Recovery tests recreated the service over the same database. This is not a live provider run or a full worker restart.

The isolated revert of the code revision produced tree 3f09e490fbe62594b965f6f547d10d82046b97f5, identical to parent 37d6ba8. No rollback was applied to the PR or production. This evidence-only follow-up is separate from the tested code commit.
