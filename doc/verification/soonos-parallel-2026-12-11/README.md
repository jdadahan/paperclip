# SOONOS parallel execution — candidate evidence, 2026-12-11

Tracking: jdadahan/djmxr#104 and #124. Extends the existing Paperclip runtime; no company, agent, issue, service, queue or schedule was created. Base: deployed f51b531ae7017f66b0700c0f8f45bc8936892f24. This candidate is not deployed and does not certify autonomous operation.

## Implemented

- Database-serialized run admission: atomic count/claim across server connections, per-agent capacity and optional instance cap, fresh company/agent pause check.
- Refill across agents when capacity becomes available. Existing persistent heartbeat_runs queue, dependency, permission, approval and budget gates retained.
- Explicit opt-in initial dispatch of assigned TODOs with no previous run, limited to allowlisted existing companies. Existing recovery owns retries; backlog/blocked/completed work is not silently reactivated.
- Company-scoped DAG mutation lock prevents cycles formed by concurrent disjoint-edge inserts. Child blocker appends preserve concurrent siblings.
- Removing the final blocker emits the native dependency-resolution wake.
- Existing dashboard shows concurrent run counts, queues, configured agent capacity and retry counts. Open slots do not imply budget/permission/dependency eligibility.
- Existing PR workflow runs regression tests against real PostgreSQL and fails if that database is unavailable.

## Configuration for a reviewed activation

Set PAPERCLIP_MAX_CONCURRENT_RUNS=8 on the existing runtime and runtimeConfig.heartbeat.maxConcurrentRuns=2 on each existing director. Do not duplicate the four directors. The instance cap also includes Chief of Staff and any other admitted run; eight director runs require those other agents to be idle.

Continuous TODO selection is disabled by default. Enabling it requires PAPERCLIP_CONTINUOUS_DISPATCH=true and PAPERCLIP_CONTINUOUS_COMPANY_IDS=dbfb58f3-c4f3-47c8-8d89-f2ec39542ca3, after live identity and approval checks. Wake-on-demand remains an agent-level gate. No setting above has been applied by this change.

Disable continuous selection with PAPERCLIP_CONTINUOUS_DISPATCH=false. Use the existing company/agent pause and active-run cancellation controls for emergency stop; disabling selection alone does not terminate an active adapter. Do not lower the cap as a substitute for cancellation.

## Observed live state

Railway project d9ae2c69-5717-45d9-a256-3f21027500b5, environment bf191432-476d-4954-aa6d-6e184e1cbd47: existing paperclip and PostgreSQL deployments SUCCESS, one replica each, persistent volumes, no staged changes. Paperclip UI SOO dashboard: 5 agents, 0 running, 0 errors, 3 blocked missions. The UI is reachable through the existing operator tunnel. Server/adapters run in Railway; Mac-closed continuation has not been tested.

Prior four-director overlap is recorded in #124 comment 7623373110 (18:13:09–18:13:45 Dubai): CTO 605d4e36-6d50-4f14-ba55-bdadd9619339, CMO 0d526601-177e-47d4-ad6a-28718fe4ce3a, CRO 6b6637e8-9341-4689-8623-95daca77bc20, Data be55916d-6d20-4cbf-ae2e-3ce5038e973c. These are prior analytical runs, not tests of this candidate.

## Validation and limits

Local server and UI TypeScript checks passed before final runtime edits; rerun on final candidate. Initial focused suite: 70 passed, 29 skipped, see local-tests.log. PostgreSQL tests cannot bind localhost in this execution sandbox (listen EPERM). HTTP/Supertest tests encounter the same restriction before handlers. Skipped tests are not passes. Independent code review performed; database concurrency and adapter execution remain separate proof obligations.

The CEO authorized at most USD 5 for the live acceptance exercise, then clarified this is not a cap on SOONOS business tasks. No business budget was changed. Existing cost ingestion is retrospective, not a certified reservation before each concurrent call; missing native cost is not zero. No paid API calls initiated for this candidate.

## Fifteen acceptance checks

| Requirement | Evidence/status for this candidate |
|---|---|
| Four directors simultaneous | Prior native overlap only; not rerun on candidate |
| Two missions per department | Admission regression written; live adapters untested |
| Eight concurrent missions | Real PostgreSQL admission test written; not eight real adapters |
| Cross-department collaboration | Native issue/comments retained; end-to-end handoff untested |
| Dependency auto-unblock | Final-blocker route regression added; runtime test pending |
| Reallocation after blockage | Shared queue refill implemented; live test pending |
| Automatic next mission | Opt-in initial TODO selection; runtime test pending |
| Interrupted worker recovery | Existing recovery retained; crash test pending |
| No duplicates | Atomic same-run claim and initial TODO check; all wake paths not certified |
| No Git conflicts | Existing worktree isolation retained; simultaneous write exercise pending |
| Budgets and permissions | Existing gates retained; strict monetary reservation unimplemented |
| Autonomous writeback | Native API retained; four live directors still need scoped execution/write access validation |
| Independent validation | Existing reviewer workflow; reviewer must differ from executor |
| Effective kill switch | Admission pause check; live active-adapter cancellation still required |
| CEO-disconnected continuity | Cloud hosting observed; Mac-closed autonomous chain untested |

## Remaining operational prerequisites

The live directors were configured read-only with shell disabled, one run each and wake-on-demand off. Do not broaden credentials or bypass approvals to manufacture acceptance. The installed djmxr checkout is a dated verification snapshot, not current main. Actual execution needs an authorized fresh workspace, isolated writable worktrees, scoped API writeback and a verified cost model. No merge, production deployment or automatic workload activation is part of this evidence.
