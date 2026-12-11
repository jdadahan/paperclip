# Chief of Staff Command Center — candidate, 11 December 2026

Extends the existing Paperclip instance and company-scoped API/UI. No new service, database, queue, agent, company, issue or executable schedule. No migration or new dependency. Candidate only; no deployment/merge authorized by this work.

## Surface and source of truth

`/:companyPrefix/command-center` and `GET /api/companies/:companyId/command-center` use existing company access checks. Native issues, projects, agents, active/today heartbeat runs, work products, review decisions, approvals, routines/triggers and today's finance ledger are read directly from PostgreSQL. No sample data or external API credentials are embedded. Poll every 30 seconds; read errors replace the display rather than showing an old successful snapshot. The native live dashboard, approvals, issue pages and budget controls remain the action surfaces. The cockpit does not dispatch work or modify runtime permissions.

Views: Dubai daily/rolling seven days/calendar month agenda, all missions with status/search filters, project dossiers, blockers/dependencies, CEO interventions/approvals, native parallel execution, existing automations, measured results, finance, approval decision history and daily CEO reports. The UI supports version-checked planning edits using the native issue document API. The monthly roadmap covers the entire current month; undated missions stay visible and are counted explicitly. Realized starts and native statuses are never inferred from planned dates.

## Additive mission document

Use the existing document API `PUT /api/issues/:issueId/documents/chief-of-staff`, format `markdown`, JSON body, and `baseRevisionId` from the current document. Empty/new documents use null. Existing revision conflicts must be reread and reconciled, never overwritten. Document writes inherit native auth, audit, locks and revision history.

```json
{
  "version": 1,
  "plannedStartAt": null,
  "dueAt": "2026-12-13T17:22:00+04:00",
  "objective": "Outcome to measure",
  "nextAction": "Owner's next action",
  "blocker": null,
  "ceoAction": null,
  "results": []
}
```

Dates require explicit timezone; null means unknown. Results require metric, numeric value, unit, measuredAt and evidence `{label,url}` using HTTP(S). Owner/state/parent/project/dependencies stay native. Evidence stays in work-products. Invalid documents produce visible warnings and no invented dates. The example is a contract example, not production data.

## Existing external schedules

The Chief of Staff coordination issue alone owns `chief-of-staff-registry`, a versioned JSON document `{version:1,observedAt,automations:[...]}`. Each observation has stable id, title, source, HTTP(S) url, status (active/paused/finished/unknown), cadence, lastRunAt, nextRunAt and lastResult. Nullable timestamps/results must remain null when unavailable. These records never execute schedules. Duplicate source+id observations collapse to the newest document's observation. Native Paperclip routines/triggers are read directly. External observations older than two hours, future timestamps or missing registries produce warnings. Source timestamps remain visible. Native routines must not replace Work schedules.

The existing Work schedule `Automation_642b1e322ee08191987805d7d21b3f65` was updated, preserving the full previous prompt, hourly schedule, enabled state, timezone and current chat. Additions cover mission/registry synchronization, daily report at the first existing cycle at/after 18:00 Dubai, once-per-date document key `ceo-report-YYYY-MM-DD`, and revision-safe updates. No second schedule was created. Delivery still depends on the existing scheduler, connector access and successful execution. The saved configuration is not proof that the first daily report has run.

## Quality and finance semantics

A native done status is shown unchanged. Evidence without independent review is explicitly unverified. A separate evidence/review indicator requires work products with known originating native executor runs and a later native review approval whose reviewer differs from every product's executor (or is a board user). A later changes-requested decision invalidates the positive indicator. This is an observed ledger indicator, not product QA certification or a replacement completion gate. Existing native completion policies remain unchanged.

Finance uses today's Dubai ledger with totals separated by currency. It does not add cost-events to their financial mirrors. Credits are not automatically revenue. Missing events are not zero actual spend; coverage counts today's runs with cost events. Business results are timestamped claims with source links, not automatically certified attribution.

## Integration limits and release gate

Authenticated browser access to the existing SOO-2 coordination mission was verified. The local operator tunnel health is OK; unauthenticated API reads correctly require board access. No cookie/token was extracted or new credential minted. The candidate endpoint/UI is not deployed; production database records were not backfilled. Work-to-Paperclip registry/report synchronization remains conditional on authorized write access and needs a real acceptance run. No Agent Studio source/link was identified and changed; this candidate adds the cockpit in the existing Paperclip board. Existing Agent Studio navigation integration, if separate, needs its identified source and an authorized candidate change; do not claim it is complete.

Before release: review candidate diff against the current release, complete full CI/build/visual QA, verify authorized Agent Studio entry point if needed, obtain CEO agreement, deploy only to the existing service, then verify real company access, native counts/URLs, schedule readback, one daily report, concurrency evidence and finance coverage. Do not claim eight concurrent autonomous missions from this cockpit. Runtime sandbox restrictions and parallel engine rollout are separate existing work.

Rollback: revert the candidate files; no schema rollback needed. The schedule prompt addition can be removed while retaining its exact prior prompt/cadence. Existing company/agent pause and cancellation controls are retained.

## Final local verification

- Full repository typecheck and build passed. Shared/server/UI were rebuilt after final refinements.
- Focused validation: 21 passing assertions/tests across shared planning/report contracts, UI states, company routing and real temporary PostgreSQL integration; no focused tests skipped.
- Browser acceptance: one passing end-to-end flow on desktop and 390px mobile. It creates native fixture records only in the existing throwaway test harness, displays an external schedule observation in the agenda, saves a Dubai deadline through native versioned documents, checks no duplicate issue, distinguishes missing finance and prepares an unsent report draft. Screenshots were inspected; no horizontal overflow.
- Default full-suite first group: 1,315 passed, one skipped, one pre-existing Git fixture setup failure under the Mac's init.defaultBranch=main. The fixture assumes master exists when pushing to a temporary local bare remote. All 59 workspace-runtime tests passed with init.defaultBranch=master supplied only through test-process environment; no global Git setting or source fixture was changed.
- Remaining default groups completed: workspace group A 1284 passed, group B 339 passed, all 90 serialized route suites (783 tests) passed. This is a resumed verification, not a claim that the original single full-suite invocation exited zero.
- No CI push, merge, deployment, production data backfill, native wake activation or paid model call. Native live acceptance and first daily report delivery remain unverified.
