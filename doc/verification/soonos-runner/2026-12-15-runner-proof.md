# SOONOS P0 autonomous runner — execution proof (2026-12-15)

Scope: GitHub mission -> Claude Code (existing Paperclip `claude_local` adapter) -> independent verification -> GitHub receipt, with persistence, interruption recovery and no double execution.
Missions: djmxr #104 / #127, soonos-company #1 (PR3 `fa78f4e`, PR7 `4a29a2e` not re-run). Base: Paperclip PR #4 head `efbfdcbe0cc5c35c7ed0a1b04ef453f584caa6d2` (not pushed, not merged, no CI triggered).
Environment: Linux 6.18, Node 22.23.5, PostgreSQL 18.1 (embedded-postgres already in the lockfile, run as non-root user because `initdb` refuses root), disposable container. No production, no Railway, no Lovable, no new schedule, no new infrastructure.

## 1. Runner prerequisites (verified)
| Item | Result |
|---|---|
| Claude Code | 2.1.347 installed; `claude -p` works non-interactively (auth provided by the host); also works as a child of Paperclip `claude_local` |
| GitHub | `gh` token has push/admin on jdadahan/djmxr and soonos-company; read/comment verified; no write to protected branches used |
| `--dangerously-skip-permissions` | NOT used. Auto-mode classifier refused it. Agent profile uses `--permission-mode acceptEdits` + an explicit `--allowedTools` list. A refused/needed permission therefore stops the run (observed, see 4.1) |

## 2. Lot #104 — 25 PostgreSQL V2 cases (real execution)
Pinned inputs, blob SHAs re-computed: harness `04c88787…`, DDL `296ec777…`, sequential fixture `4243d5d5…` (all match the pins in #104 comment 7703951819). Checkout HEAD == PR4 `efbfdcbe`, tracked tree clean (the only untracked file is the harness at the documented path).
Command: `SOONOS_BRIDGE_ISOLATED_TEST=1 pnpm --filter @paperclipai/db exec tsx src/soonos-bridge-pg-smoke.mjs <ddl> <smoke>` (non-root user), exit 0.
Result: **25/25 PASS** — 18 sequential (17 notices + rollback), concurrent unique reservation (blocking backend observed, 1 row), legacy-alias race (observed blocking, 0 aliases), alias-first race (observed blocking, 0 runs, 1 alias), 4 REPEATABLE READ / SERIALIZABLE refusals. Log: `pg-v2-25-cases.log`. Temp cluster directory removed by the helper (`/tmp/pgrun` holds no cluster afterwards).
Defects found in V2 DDL/harness: **none**. Not done: integration of the CAS/alias fence into Paperclip's transaction and legacy-writer audit (CTO), Mac regression.

## 3. Mechanism (`scripts/soonos-runner/`)
- Mission = GitHub comment that *starts with* `<!-- soonos-mission:v1 -->` + one json block. Accepted only from allow-listed authors with OWNER/MEMBER/COLLABORATOR association, target inside allowed roots (realpath), acceptance command from a short allow-list without `-e/-c/exec/dlx…`. Receipts can never be parsed as missions (sanitised + marker rule).
- `operation_id = sha256(repoId, issue, decision, slot, revision)` (contract of `GITHUB-FIRST-DISPATCH-CONTRACT.md`); persisted state per op with owner, fence, lease heartbeat, attempts, run IDs, cost, wake keys, acceptance, receipt URL. Claim is mutex-protected: `new | resume (fence+1) | duplicate | replay`. Every write checks the fence.
- Dispatch: creates ONE Paperclip issue assigned to the existing agent (`assigneeAdapterOverrides.adapterConfig.cwd` = mission target) so the existing heartbeat/`claude_local` adapter executes; the persisted issue id (or the `[soonos-op:<id>]` marker) prevents a second issue.
- Supervision: acceptance is verified **first** (new commit on the mission branch, clean tracked tree, protected files untouched, acceptance command exit 0); only then does it consider retries. A refused/needed permission (structured `permission_denials` or agent comment) -> `blocked-approval`, run cancelled, never auto-retried. Bounded attempts, cost (fail-closed on unknown cost), time; idempotent wake keys `op:attempt:n`; unreachable Paperclip -> backoff then non-terminal exit 75 (resumable).
- Verdict closes the Paperclip issue (stops Paperclip continuation runs) *after* the fence check, then posts an idempotent receipt (PROTOCOL §4 format) on the canonical GitHub issue. Terminal ops are never re-dispatched; `resume` re-posts a missing receipt.
- States: queued / running / blocked-approval / blocked-technical / ready-for-CEO (the runner never sets `done` on GitHub; merge is a CEO gate).
- Tests: `node --test scripts/soonos-runner/runner.test.mjs` -> **19/19** (includes 8 real concurrent processes claiming one op: exactly 1 `new`, 7 `duplicate`).

## 4. Real executions (receipts on djmxr #127)
| Mission | Verdict | Dispatch->verdict | Runs | Cost (Paperclip-reported) | Receipt |
|---|---|---|---|---|---|
| A clamp (pre-fix runner) | ready-for-CEO, 6/6 | 16 s | 3 (1 wasted after verdict, defect fixed) | $0.0988 | 7724799229 |
| B semver, runner SIGKILL mid-run + restart | ready-for-CEO, 15/15 | 47 s | 3 executed (+1 queued retry never started) | $0.4466 | 7724823831 |
| C rpn, agent process SIGKILL + Paperclip server restart | ready-for-CEO, 14/14 | 66 s | 2 | unknown (killed run reported none; declared, not invented) | 7724859819 |
| D wordFreq, hardened runner | ready-for-CEO, 5/5 | 16 s | 2 | $0.3044 | 7724928468 |
Missions: comments 7724773194, 7724806036, 7724835774, 7724922533. CEO interventions: **0** in all four.

### 4.1 Observed stops (first manual probe, before the runner)
Run 1 hit `max_turns_exhausted` after finishing the work; Paperclip auto-scheduled a retry which cost $0.90 re-doing nothing, and the agent then stalled asking for permission to close its own Paperclip issue (it also left `mark_done.sh`/`update_issue.py`). Fixes: agent forbidden to call Paperclip; supervisor verifies acceptance first; supervisor closes the issue; stray files reported in the receipt.

### 4.2 Interruption results
- Runner killed -9 at 05:36:25 with the agent running; immediate restart -> `duplicate`, exit 3 (live lease, no second execution); restart after lease expiry (20 s test lease) -> `resume (fence 2)`, verdict 8 s later, same Paperclip issue, no new issue.
- Agent process group killed -9 at 05:37:52 + server SIGTERM 05:37:55, back 05:38:14: runner logged `paperclip unavailable (1/6), (2/6)`, kept state, recovered and reached `ready-for-CEO` at 05:39:00 (total ~66 s). Paperclip's own recovery re-ran the work; the runner only verified.
- Crash between verdict and receipt (mission A): re-run posted the receipt exactly once; third run was a no-op; zero new Paperclip runs.
- Concurrent duplicate claims: unit-level real processes (8->1).
Not exercised live: a real permission refusal on a mission (unit-tested only), provider outage (Anthropic) distinct from Paperclip outage, context expiry, lock script `mission-lock.sh` (`locks` branch not touched — pushing it is outside this branch authorisation).

## 5. Independent review (second Claude Code instance, read-only, no shared context)
8 findings, all accepted: (1) receipt could be re-read as a mission; (2) permission request not honoured while a retry was queued, attempt cap not enforced on Paperclip-spawned runs; (3) lease shorter than acceptance, side effects before fence check, pid-only owner; (4) mission editable after dispatch; (5) acceptance runnable as arbitrary code / dirty tree / symlink root; (6) unknown cost counted as $0; (7) receipt dedup forgeable / not retried; (8) `rearm` re-blocked at once. Each fixed with a regression test (`review#N` tests). Limits kept: lock TTL fixed at 240 min and not renewed; report list-then-post is not mutexed across processes; per-run cost cannot be capped inside a run (adapter has no budget flag, only turns/timeout).

## 6. Verdict (this scope only)
**GO — isolated scope**: a GitHub mission triggered real Claude Code through the existing adapter, produced verifiable commits/tests, survived runner death, agent death and server restart without CEO action and without double execution, and reported back to GitHub.
**NO-GO unchanged for**: production/Railway activation, merge of PR4/PR3/PR7, Paperclip-schema integration of the V2 CAS, Mac/Codex/ChatGPT Work/Claude Chat paths, scheduled auto-trigger (a poller/schedule would be new infrastructure and was not created: `run`/`resume` are invoked by an existing supervisor or by the CoS loop). The "independent QA" here is a second Claude instance plus author tests; the CTO/Security independent run on the same SHA is still required.
Cost: Paperclip-reported API-equivalent usage $0.0988 + $0.4466 + $0.3044 for missions A, B, D, plus the first manual probe (the retry run alone reported $0.90; its other runs reported no cost) and my own headless probes and the review (not itemised); billing type reported `subscription_included`; real marginal spend not attributable.

## 7. Autonomous trigger — `watch` mode
`runner.mjs watch --repo OWNER/REPO --issue N` is one long-lived process (resume + run loop, bounded backoff, stops on SIGTERM). It replaces any external caller or schedule: start it once under the existing process supervisor.
Live proof: mission E (comment 7725430261) posted at 06:07:35 while `watch` ran; op created 06:07:44; verdict ready-for-CEO 06:08:02 (3/3 tests, disposable target); receipt https://github.com/jdadahan/djmxr/issues/127#issuecomment-7725439461. Manual runner calls after the comment: 0. Not proven: watch under a real process supervisor across a host reboot (the resume path itself is proven in section 4.2).
