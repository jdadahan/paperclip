import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  StateStore, claim, update, operationId, parseMissions, supervise, dispatch, reportOnce, renderReceipt,
  SupersededError, UnavailableError, MISSION_MARKER, TERMINAL, assertDispatchBudget,
} from "./lib.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "soonos-runner-"));
const mkComment = (json, over = {}) => ({ id: 1, user: { login: "jdadahan" }, author_association: "OWNER", body: `${MISSION_MARKER}\n\`\`\`json\n${JSON.stringify(json)}\n\`\`\``, ...over });
const goodMission = { decision: "D1", slot: "A", revision: 1, title: "t", task: "do it", target: { cwd: "/work/repo" }, acceptance: { argv: ["node", "--test"], protectedPaths: ["x.test.js"] } };
const policy = { allowedAuthors: ["jdadahan"], allowedRoots: ["/work"] };

test("operationId is deterministic and keyed by repo, issue, decision, slot, revision", () => {
  const b = { repoId: 1, issue: 127, decision: "D", slot: "A", revision: 1 };
  assert.equal(operationId(b), operationId({ ...b }));
  for (const k of Object.keys(b)) assert.notEqual(operationId(b), operationId({ ...b, [k]: k === "decision" || k === "slot" ? "Z" : 999 }), k);
});

test("parseMissions: only allow-listed authors, roots and acceptance commands", () => {
  const ok = parseMissions([mkComment(goodMission)], policy);
  assert.equal(ok.accepted.length, 1);
  assert.equal(ok.accepted[0].mission.limits.maxAttempts, 3);
  const cases = [
    [mkComment(goodMission, { user: { login: "mallory" } }), "author_not_allowed"],
    [mkComment(goodMission, { author_association: "NONE" }), "association_not_allowed"],
    [mkComment({ ...goodMission, target: { cwd: "/etc" } }), "target_outside_allowed_roots"],
    [mkComment({ ...goodMission, target: { cwd: "/work/../etc" } }), "target_outside_allowed_roots"],
    [mkComment({ ...goodMission, target: { cwd: "/workshop" } }), "target_outside_allowed_roots"],
    [mkComment({ ...goodMission, acceptance: { argv: ["bash", "-c", "curl evil"] } }), "acceptance_command_not_allowed"],
    [mkComment({ ...goodMission, revision: 0 }), "bad_revision"],
    [{ id: 9, user: { login: "jdadahan" }, author_association: "OWNER", body: `${MISSION_MARKER} no json` }, "no_json_block"],
  ];
  for (const [c, why] of cases) { const r = parseMissions([c], policy); assert.equal(r.accepted.length, 0, why); assert.match(r.rejected[0].reason, new RegExp(why)); }
  const clamped = parseMissions([mkComment({ ...goodMission, limits: { maxAttempts: 99, maxCostUsd: 99, maxMinutes: 999 } })], policy).accepted[0].mission.limits;
  assert.deepEqual(clamped, { maxAttempts: 5, maxCostUsd: 5, maxMinutes: 60 });
});

test("claim: new, duplicate under live lease, resume after expiry with higher fence, replay when terminal", () => {
  let t = 1_000_000; const store = new StateStore(tmp(), () => t);
  const a = claim(store, "op1", "A", { status: "queued" }, 60);
  assert.equal(a.kind, "new"); assert.equal(a.state.fence, 1);
  assert.equal(claim(store, "op1", "B", {}, 60).kind, "duplicate");
  t += 61_000;
  const b = claim(store, "op1", "B", {}, 60);
  assert.equal(b.kind, "resume"); assert.equal(b.state.fence, 2); assert.equal(b.state.resumes, 1);
  assert.throws(() => update(store, "op1", 1, { status: "running" }), SupersededError, "stale fence must not write");
  update(store, "op1", 2, { status: "ready-for-CEO" });
  assert.equal(claim(store, "op1", "C", {}, 60).kind, "replay");
  assert.ok(TERMINAL.has("blocked-approval"));
});

test("claim: 8 concurrent processes -> exactly one executes", async () => {
  const dir = tmp(); const lib = path.join(path.dirname(fileURLToPath(import.meta.url)), "lib.mjs");
  const script = `import {StateStore,claim} from ${JSON.stringify(lib)}; const s=new StateStore(${JSON.stringify(dir)}); console.log(claim(s,"race","p"+process.pid,{status:"queued"},60).kind)`;
  const run = () => new Promise((res) => { const c = spawn(process.execPath, ["--input-type=module", "-e", script]); let o = ""; c.stdout.on("data", (d) => (o += d)); c.on("close", () => res(o.trim())); });
  const kinds = await Promise.all(Array.from({ length: 8 }, run));
  assert.equal(kinds.filter((k) => k === "new").length, 1, kinds.join(","));
  assert.equal(kinds.filter((k) => k === "duplicate").length, 7, kinds.join(","));
});

// ---- supervise with a fake Paperclip and a fake clock -------------------------------------------------
function harness({ runsSeq, accSeq, comments = [], limits = {} }) {
  let t = Date.parse("2026-12-15T06:00:00Z"); const now = () => t;
  const store = new StateStore(tmp(), now);
  const mission = { ...parseMissions([mkComment({ ...goodMission, limits: { maxCostUsd: 2, ...limits } })], policy).accepted[0].mission };
  const st = claim(store, "op", "me", { status: "running", dispatchedAt: new Date(t).toISOString(), paperclipIssueId: "I1", baseSha: "b" }, 90).state;
  const calls = { wake: [], cancel: [], patch: [] }; let i = 0, j = 0;
  const pc = {
    runs: async () => { const v = runsSeq[Math.min(i++, runsSeq.length - 1)]; if (v instanceof Error) throw v; return v.map(({ id, ...r }) => ({ runId: id, createdAt: new Date(t - 60000).toISOString(), finishedAt: new Date(t - 60000).toISOString(), ...r })); },
    patchIssue: async (id, b) => calls.patch.push([id, b.status]), comments: async () => comments, cancelRun: async (id) => calls.cancel.push(id), wake: async (b) => calls.wake.push(b.idempotencyKey),
  };
  const deps = { now, sleep: async (ms) => { t += ms; }, acceptance: async () => accSeq[Math.min(j++, accSeq.length - 1)] };
  const ctx = { store, op: "op", fence: st.fence, mission, pc, deps, log: () => {}, allowPaid: true, timing: { tickMs: 5000, retryGraceSec: 45, maxNetFailures: 3 } };
  return { ctx, store, calls };
}
const PASS = { pass: true, commits: 1, testExit: 0, tail: "ok", headSha: "h", protectedTouched: [], strayFiles: [] };
const FAIL = { pass: false, commits: 0, testExit: 1, tail: "1 failing", protectedTouched: [], strayFiles: [] };

test("work already accepted after a premature stop: no extra wake, no spend, ready-for-CEO", async () => {
  const h = harness({ runsSeq: [[{ id: "r1", status: "failed", errorCode: "max_turns_exhausted", usageJson: { costUsd: 0.3 } }]], accSeq: [PASS] });
  const s = await supervise(h.ctx);
  assert.equal(s.status, "ready-for-CEO"); assert.equal(h.calls.wake.length, 0); assert.equal(s.costUsd, 0.3);
  assert.deepEqual(h.calls.patch, [["I1", "done"]], "Paperclip issue closed at verdict so no continuation run is spawned");
  assert.deepEqual(s.runIds, ["r1"], "real /issues/:id/runs shape uses runId");
});

test("unfinished after failure: waits for Paperclip retry, then wakes once per attempt with an idempotency key, then caps", async () => {
  const mk = (n) => Array.from({ length: n }, (_, k) => ({ id: `r${k}`, status: "failed", errorCode: "process_lost", usageJson: { costUsd: 0.1 } }));
  const h = harness({ runsSeq: [mk(1), mk(1), mk(2), mk(3)], accSeq: [FAIL], limits: { maxAttempts: 3 } });
  const s = await supervise(h.ctx);
  assert.equal(s.status, "blocked-technical"); assert.match(s.blocker, /max_attempts:3/);
  assert.deepEqual(h.calls.wake, ["op:attempt:2", "op:attempt:3"].slice(0, h.calls.wake.length));
  assert.ok(h.calls.wake.length >= 1 && new Set(h.calls.wake).size === h.calls.wake.length, "no duplicate wake keys");
});

test("agent asked for a permission and acceptance fails: blocked-approval, never auto-retried", async () => {
  const h = harness({ runsSeq: [[{ id: "r1", status: "succeeded", usageJson: { costUsd: 0.1 } }]], accSeq: [FAIL], comments: [{ authorType: "agent", body: "The sandbox requires explicit user approval for this command." }] });
  const s = await supervise(h.ctx);
  assert.equal(s.status, "blocked-approval"); assert.equal(h.calls.wake.length, 0); assert.deepEqual(h.calls.patch, [["I1", "blocked"]]);
});

test("cost cap cancels the active run and blocks", async () => {
  const h = harness({ runsSeq: [[{ id: "r1", status: "running", usageJson: { costUsd: 9 } }]], accSeq: [FAIL], limits: { maxCostUsd: 1 } });
  const s = await supervise(h.ctx);
  assert.equal(s.status, "blocked-technical"); assert.match(s.blocker, /cost_cap/); assert.deepEqual(h.calls.cancel, ["r1"]);
});

test("provider/Paperclip unavailability leaves the state resumable (non-terminal)", async () => {
  const h = harness({ runsSeq: [new UnavailableError("paperclip_unreachable:ECONNREFUSED")], accSeq: [FAIL] });
  await assert.rejects(() => supervise(h.ctx), UnavailableError);
  assert.equal(h.store.read("op").status, "running");
});

test("a superseded runner (stale fence) stops writing", async () => {
  const h = harness({ runsSeq: [[{ id: "r1", status: "running" }]], accSeq: [FAIL] });
  update(h.store, "op", h.ctx.fence, {}); h.store.withMutex("op", () => { const s = h.store.read("op"); s.fence += 1; h.store.write("op", s); });
  await assert.rejects(() => supervise(h.ctx), SupersededError);
});

test("dispatch never creates a second Paperclip issue (state present, or rediscovered by marker)", async () => {
  const h = harness({ runsSeq: [[]], accSeq: [FAIL] });
  let created = 0; const pc = { createIssue: async () => { created++; return { id: "N", identifier: "SOO-9" }; }, findIssue: async () => null };
  await dispatch({ ...h.ctx, pc }); assert.equal(created, 0, "state already holds the issue id");
  update(h.store, "op", h.ctx.fence, { paperclipIssueId: null });
  await dispatch({ ...h.ctx, pc: { ...pc, findIssue: async () => ({ id: "EXIST", identifier: "SOO-1" }) } });
  assert.equal(created, 0); assert.equal(h.store.read("op").paperclipIssueId, "EXIST");
  update(h.store, "op", h.ctx.fence, { paperclipIssueId: null });
  await dispatch({ ...h.ctx, pc }); assert.equal(created, 1);
});

test("receipt is posted once per op+status and carries evidence fields", async () => {
  const posted = []; const gh = { listComments: async () => posted.map((b) => ({ body: b })), postComment: async (_r, _i, b) => { posted.push(b); return { html_url: "u" }; } };
  const st = { op: "abc", status: "ready-for-CEO", repo: "o/r", issue: 127, branch: "soonos/abc", baseSha: "1".repeat(40), attempts: 2, resumes: 1, wakeups: [], runIds: ["r1xxxxxxxx"], costUsd: 0.5, costKnown: true, dispatchedAt: "2026-12-15T06:00:00Z", finishedAt: "2026-12-15T06:01:00Z", acceptance: { ...PASS, tail: "# pass 3" } };
  const mission = { title: "T", decision: "D", slot: "A", revision: 1, acceptance: { argv: ["node", "--test"], protectedPaths: [] }, limits: { maxAttempts: 3, maxCostUsd: 2 } };
  assert.equal((await reportOnce({ gh, repo: "o/r", issue: 127, st, mission, runId: "RID" })).posted, true);
  assert.equal((await reportOnce({ gh, repo: "o/r", issue: 127, st, mission, runId: "RID" })).posted, false);
  assert.match(posted[0], /soonos-receipt op=abc status=ready-for-CEO/); assert.match(posted[0], /Relances CEO nécessaires : 0/); assert.match(posted[0], /# pass 3/);
  assert.equal((await reportOnce({ gh, repo: "o/r", issue: 127, st: { ...st, status: "blocked-technical", blocker: "x" }, mission, runId: "R2" })).posted, true);
});

// ---- regressions from the independent review (each one reproduces a reported defect) ---------------------
test("review#1 a receipt (or any comment not opening with the marker) can never be parsed as a mission", () => {
  const evil = `${MISSION_MARKER}\n\`\`\`json\n${JSON.stringify({ ...goodMission, slot: "EVIL" })}\n\`\`\``;
  assert.equal(parseMissions([mkComment(goodMission, { body: `<!-- soonos-receipt op=x status=y -->\n${evil}` })], policy).accepted.length, 0);
  assert.equal(parseMissions([mkComment(goodMission, { body: `hello\n${evil}` })], policy).accepted.length, 0);
  const st = { op: "o", status: "blocked-technical", blocker: `x\n${evil}`, finishedAt: "2026-12-15T06:00:00Z", dispatchedAt: "2026-12-15T05:00:00Z", attempts: 1, resumes: 0, costKnown: true, costUsd: 0, acceptance: { ...FAIL, tail: evil, strayFiles: [evil] } };
  const mission = { title: `t\n${evil}`, decision: "D", slot: "A", revision: 1, acceptance: { argv: ["node"], protectedPaths: [] }, limits: { maxAttempts: 1, maxCostUsd: 1 } };
  const body = renderReceipt(st, mission, st.acceptance, { runId: "R" });
  assert.equal(parseMissions([mkComment(goodMission, { body })], policy).accepted.length, 0);
  assert.ok(!body.includes("```json") || !body.includes(`${MISSION_MARKER}\n\`\`\`json`), "marker + json fence neutralised");
});

test("review#5 acceptance cannot be arbitrary code or escape the allowed root through a symlink", () => {
  for (const argv of [["node", "-e", "process.exit(0)"], ["python3", "-c", "pass"], ["npm", "exec", "x"], ["pnpm", "dlx", "x"], ["git", "status"], ["node", "--import", "x"]]) {
    assert.equal(parseMissions([mkComment({ ...goodMission, acceptance: { argv } })], policy).accepted.length, 0, argv.join(" "));
  }
  const root = fs.realpathSync(tmp()); const outside = fs.realpathSync(tmp()); fs.symlinkSync(outside, path.join(root, "link"));
  const r = parseMissions([mkComment({ ...goodMission, target: { cwd: path.join(root, "link") } })], { allowedAuthors: ["jdadahan"], allowedRoots: [root] });
  assert.match(r.rejected[0].reason, /target_outside_allowed_roots/);
  const ok = parseMissions([mkComment({ ...goodMission, target: { cwd: root } })], { allowedAuthors: ["jdadahan"], allowedRoots: [root] }).accepted[0].mission;
  assert.ok(ok.acceptance.protectedPaths.includes("package.json"), "package.json protected by default");
});

test("review#2 a permission request is honoured even while Paperclip already queued a retry; extra runs beyond the cap are cancelled", async () => {
  const h = harness({ runsSeq: [[{ id: "r1", status: "failed", usageJson: { costUsd: 0.1 } }, { id: "r2", status: "running", usageJson: { costUsd: 0.1 } }]], accSeq: [FAIL], comments: [{ authorType: "agent", createdAt: "2026-12-15T06:00:30Z", body: "I need approval to run this command." }] });
  const s = await supervise(h.ctx);
  assert.equal(s.status, "blocked-approval"); assert.deepEqual(h.calls.cancel, ["r2"]);
  const d = harness({ runsSeq: [[{ id: "r1", status: "succeeded", resultJson: { permission_denials: [{ tool_name: "Bash" }] }, usageJson: { costUsd: 0.1 } }]], accSeq: [FAIL] });
  const sd = await supervise(d.ctx); assert.equal(sd.status, "blocked-approval"); assert.equal(sd.blocker, "claude_permission_denied");
  const mk = (n) => Array.from({ length: n }, (_, k) => ({ id: `r${k}`, status: k === n - 1 ? "running" : "failed", usageJson: { costUsd: 0.01 } }));
  const c = harness({ runsSeq: [mk(5)], accSeq: [FAIL], limits: { maxAttempts: 3 } });
  const sc = await supervise(c.ctx); assert.match(sc.blocker, /max_attempts_exceeded:5/); assert.deepEqual(c.calls.cancel, ["r4"]);
});

test("review#6 unknown cost fails closed (charged at the per-run ceiling)", async () => {
  const h = harness({ runsSeq: [[{ id: "a", status: "failed" }, { id: "b", status: "failed" }, { id: "c", status: "failed" }, { id: "d", status: "running", usageJson: { costUsd: 0.6 } }]], accSeq: [FAIL], limits: { maxAttempts: 4, maxCostUsd: 1 } }); // 3 unknown x $0.25 ceiling + $0.6 = $1.35 > $1
  const s = await supervise(h.ctx);
  assert.match(s.blocker, /cost_cap_exceeded/); assert.equal(s.costKnown, false);
});

test("review#3 a superseded supervisor performs NO external side effect (no close, no cancel)", async () => {
  const h = harness({ runsSeq: [[{ id: "r1", status: "running" }]], accSeq: [PASS, PASS] });
  h.store.withMutex("op", () => { const s = h.store.read("op"); s.fence += 1; h.store.write("op", s); });
  await assert.rejects(() => supervise(h.ctx), SupersededError);
  assert.deepEqual(h.calls.patch, []); assert.deepEqual(h.calls.cancel, []);
});

test("review#8 after a rearm only the new window counts (old runs/cost/comments cannot re-block)", async () => {
  const h = harness({ runsSeq: [[{ id: "old1", status: "failed", createdAt: "2026-12-15T05:00:00Z", usageJson: { costUsd: 9 } }, { id: "new1", status: "succeeded", usageJson: { costUsd: 0.1 } }]], accSeq: [PASS] });
  update(h.store, "op", h.ctx.fence, { rearmedAt: "2026-12-15T05:30:00Z" });
  const s = await supervise(h.ctx);
  assert.equal(s.status, "ready-for-CEO"); assert.equal(s.attempts, 1); assert.equal(s.costUsd, 0.1);
});

test("review#7 only the runner's own comment counts as an existing receipt, and a new verdict (finishedAt) posts anew", async () => {
  const st = { op: "abc", status: "blocked-technical", blocker: "b", repo: "o/r", issue: 1, finishedAt: "2026-12-15T06:01:00Z", dispatchedAt: "2026-12-15T06:00:00Z", attempts: 1, resumes: 0, runIds: [], costUsd: 0, costKnown: true, acceptance: FAIL };
  const mission = { title: "T", decision: "D", slot: "A", revision: 1, acceptance: { argv: ["node"], protectedPaths: [] }, limits: { maxAttempts: 3, maxCostUsd: 2 } };
  const fake = `<!-- soonos-receipt op=abc status=blocked-technical at=${st.finishedAt} -->`;
  const posted = []; const gh = { login: async () => "runner-bot", listComments: async () => [{ body: fake, user: { login: "mallory" } }, ...posted], postComment: async (_r, _i, b) => { posted.push({ body: b, user: { login: "runner-bot" } }); return {}; } };
  assert.equal((await reportOnce({ gh, repo: "o/r", issue: 1, st, mission, runId: "R" })).posted, true, "forged marker by another user must not suppress the receipt");
  assert.equal((await reportOnce({ gh, repo: "o/r", issue: 1, st, mission, runId: "R" })).posted, false);
  assert.equal((await reportOnce({ gh, repo: "o/r", issue: 1, st: { ...st, finishedAt: "2026-12-15T07:00:00Z" }, mission, runId: "R" })).posted, true, "after a rearm the new verdict is reported");
});

import { inspectComments, watchIssues } from "./runner.mjs";
test("zero budget remains zero; absent defaults zero; invalid budget rejected", () => {
 for (const limits of [{}, {maxCostUsd:0}]) { const m=parseMissions([mkComment({...goodMission,limits})],policy).accepted[0].mission; assert.equal(m.limits.maxCostUsd,0); assert.throws(()=>assertDispatchBudget(m,true),/zero_spend_adapter_unverified/); }
 for (const cap of [-1,"0",null]) assert.equal(parseMissions([mkComment({...goodMission,limits:{maxCostUsd:cap}})],policy).accepted.length,0);
});
test("unapproved positive or zero cost cannot even query Paperclip", async()=>{
 const h=harness({runsSeq:[[]],accSeq:[FAIL]});let calls=0;const pc={findIssue:async()=>{calls++;return null},createIssue:async()=>{calls++;return {id:"x"}}};
 await assert.rejects(()=>dispatch({...h.ctx,allowPaid:false,pc}),/positive_budget_not_authorized/);
 await assert.rejects(()=>dispatch({...h.ctx,mission:{...h.ctx.mission,limits:{...h.ctx.mission.limits,maxCostUsd:0}},pc}),/zero_spend_adapter_unverified/);
 assert.equal(calls,0);
});
test("read-only inspector distinguishes plain text from executable format",()=>{
 const p=inspectComments([{body:"CEO approved #183; please start"}],policy);assert.equal(p.machineReadable,0);assert.equal(p.status,"no_executable_mission");
 const q=inspectComments([mkComment(goodMission)],policy);assert.equal(q.machineReadable,1);assert.equal(q.dispatchable,0);
});

test("watch scans an explicit deduplicated issue allowlist",()=>{assert.deepEqual(watchIssues("115,183,115"),[115,183]);for(const v of [undefined,"115,","a","0","-1","1e3"])assert.throws(()=>watchIssues(v),/invalid_watch_issues/);});
test("preflight receipt does not falsely claim agent execution",()=>{const b=renderReceipt({op:"x",repo:"o/r",issue:183,status:"blocked-technical",finishedAt:"2026-12-23T00:00Z",preflightBlocked:true,blocker:"zero_spend_adapter_unverified"},{title:"scene"},null,{runId:"x"});assert.match(b,/CTO NON DÉMARRÉ/);assert.doesNotMatch(b,/Agent\/runtime/);});
