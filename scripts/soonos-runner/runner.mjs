#!/usr/bin/env node
// Usage:
//   runner.mjs run    --repo OWNER/REPO --issue N [--comment ID]   scan GitHub issue for authorized missions, dispatch, supervise, report
//   runner.mjs watch  --repo OWNER/REPO --issues 115,183 [--interval SEC]  resume + scan explicitly approved issue inboxes
//   runner.mjs inspect --repo OWNER/REPO --issue N                 read-only mission format check
//   runner.mjs resume                                              resume every non-terminal operation found in the state dir (restart recovery)
//   runner.mjs status                                              print persisted state
//   runner.mjs rearm  --op ID                                      CoS/CTO only: reopen a blocked operation (new attempt budget)
// Env: PAPERCLIP_URL, PAPERCLIP_COMPANY_ID, PAPERCLIP_AGENT_ID, SOONOS_RUNNER_STATE, SOONOS_ALLOWED_AUTHORS, SOONOS_ALLOWED_ROOTS,
//      SOONOS_LOCK_SCRIPT (path to mission-lock.sh; optional), SOONOS_LOCK_REMOTE_URL (optional)
import os from "node:os";
import crypto from "node:crypto";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  StateStore, TERMINAL, claim, update, parseMissions, operationId, paperclipClient, prepareTarget, assertDispatchBudget,
  verifyAcceptance, dispatch, supervise, reportOnce, SupersededError, UnavailableError,
} from "./lib.mjs";

const execFileP = promisify(execFile);
const log = (m) => console.error(`[soonos-runner ${new Date().toISOString()}] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const ghCli = {
  async api(args) { return (await execFileP("gh", ["api", ...args], { maxBuffer: 16e6 })).stdout; },
  async login() { return (JSON.parse(await this.api(["user"])).login); },
  async repoId(repo) { return Number(JSON.parse(await this.api([`repos/${repo}`])).id); },
  async listComments(repo, issue) { return JSON.parse(await this.api([`repos/${repo}/issues/${issue}/comments?per_page=100`, "--paginate", "--slurp"])).flat(); },
  async postComment(repo, issue, body) { return JSON.parse(await this.api(["-X", "POST", `repos/${repo}/issues/${issue}/comments`, "-f", `body=${body}`])); },
};

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a.startsWith("--")) { const k = a.slice(2); out[k] = argv[i + 1]?.startsWith("--") || i + 1 >= argv.length ? true : argv[++i]; } else out._.push(a); }
  return out;
}

function config(env = process.env) {
  const need = (k) => { if (!env[k]) throw new Error(`missing env ${k}`); return env[k]; };
  return {
    allowPaid: env.SOONOS_ALLOW_PAID_DISPATCH === "explicitly-approved",
    stateDir: env.SOONOS_RUNNER_STATE ?? path.join(os.homedir(), ".soonos-runner", "state"),
    allowedAuthors: (env.SOONOS_ALLOWED_AUTHORS ?? "jdadahan").split(","),
    allowedRoots: (env.SOONOS_ALLOWED_ROOTS ?? "").split(",").filter(Boolean).map((p) => path.resolve(p)),
    leaseSec: Number(env.SOONOS_LEASE_SEC ?? 180),
    lockScript: env.SOONOS_LOCK_SCRIPT, lockUrl: env.SOONOS_LOCK_REMOTE_URL,
    pc: paperclipClient({ baseUrl: env.PAPERCLIP_URL ?? "http://127.0.0.1:3100", companyId: need("PAPERCLIP_COMPANY_ID"), agentId: need("PAPERCLIP_AGENT_ID") }),
  };
}

async function lockCmd(cfg, verb, key, owner, runId) {
  if (!cfg.lockScript) return null;
  const env = { ...process.env, ...(cfg.lockUrl ? { LOCK_URL: cfg.lockUrl } : {}) };
  const a = verb === "acquire" ? ["acquire", key, owner, runId, String(cfg.lockTtlMin ?? 240), "soonos-runner"] : ["release", key, owner, runId];
  try { await execFileP("bash", [cfg.lockScript, ...a], { env }); return `${key}@${runId}`; }
  catch (e) { if (e.code === 3) throw new Error(`mission_locked_by_other:${key}`); throw e; }
}

export async function runOperation({ cfg, store, op, owner, claimed, mission, repo, issue, deps }) {
  const fence = claimed.state.fence;
  const ctx = { store, op, fence, mission, pc: cfg.pc, deps, log, timing: cfg.timing, allowPaid: cfg.allowPaid };
  try {
    assertDispatchBudget(mission, cfg.allowPaid);
    if (!claimed.state.baseSha) { const t = await prepareTarget(mission, op); update(store, op, fence, t); }
    await dispatch(ctx);
    const st = await supervise(ctx);
    const runId = `CLAUDE-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12)}-${op.slice(0, 8)}`;
    const rep = await reportOnce({ gh: deps.gh, repo, issue, st, mission, runId });
    update(store, op, fence, { reportedAt: store.iso(), receiptUrl: rep.url ?? st.receiptUrl ?? null });
    return { status: st.status, receipt: rep };
  } catch (e) {
    if (e instanceof SupersededError) { log(`superseded: ${e.message}`); return { status: "superseded" }; }
    if (e instanceof UnavailableError) { log(`paperclip unavailable, state kept resumable: ${e.message}`); return { status: "resumable", error: e.message }; }
    const st = update(store, op, fence, { status: "blocked-technical", blocker: `runner_error:${e.message}`.slice(0, 300), finishedAt: store.iso() });
    const rep = await reportOnce({ gh: deps.gh, repo, issue, st, mission, runId: `CLAUDE-error-${op.slice(0, 8)}` });
    update(store, op, fence, { reportedAt: store.iso(), receiptUrl: rep.url ?? null });
    return { status: "blocked-technical", error: e.message };
  }
}

export function watchIssues(raw) {
  const values=String(raw ?? '').split(',').map(s=>s.trim());
  if (!values.length || values.length>100 || values.some(s=>!/^\d+$/.test(s) || !Number.isSafeInteger(Number(s)) || Number(s)<1)) throw new Error('invalid_watch_issues');
  return [...new Set(values.map(Number))];
}

export function inspectComments(comments, policy) {
  const { accepted, rejected } = parseMissions(comments, policy);
  return { comments: comments.length, machineReadable: accepted.length, rejected,
    dispatchable: 0, status: accepted.length ? "blocked_pending_runtime_and_budget_verification" : "no_executable_mission" };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const a = args(argv); const cmd = a._[0];
  if (cmd === "inspect") {
    const policy = { allowedAuthors: (env.SOONOS_ALLOWED_AUTHORS ?? "jdadahan").split(","), allowedRoots: (env.SOONOS_ALLOWED_ROOTS ?? "").split(",").filter(Boolean).map(p => path.resolve(p)) };
    const comments = await ghCli.listComments(a.repo, Number(a.issue));
    const result = inspectComments(comments, policy);
    console.log(JSON.stringify(result));
    return 0;
  }
  const cfg = config(env);
  const store = new StateStore(cfg.stateDir);
  const deps = { sleep, now: () => Date.now(), acceptance: verifyAcceptance, gh: ghCli };
  const owner = `${os.hostname()}:${process.pid}:${crypto.randomUUID()}`; // unique even across containers sharing a pid space
  if (cmd === "status") { for (const op of store.list()) { const s = store.read(op); console.log(JSON.stringify({ op, status: s.status, attempts: s.attempts, resumes: s.resumes, fence: s.fence, costUsd: s.costUsd, blocker: s.blocker })); } return 0; }
  if (cmd === "rearm") { store.withMutex(a.op, () => { const s = store.read(a.op); if (!s) throw new Error("unknown op"); s.status = "running"; s.fence += 1; s.blocker = null; s.finishedAt = null; s.reportedAt = null; s.wakeups = []; s.rearmedAt = store.iso(); s.dispatchedAt = store.iso(); s.heartbeatAt = store.iso(); s.owner = null; store.write(a.op, s); }); return 0; }

  if (cmd === "watch") { // one long-lived process: resume interrupted ops, then pick up new authorized missions, forever
    const issueList = watchIssues(a.issues ?? a.issue ?? env.SOONOS_WATCH_ISSUES);
    const secs = Number(a.interval ?? 30);
    if (!Number.isFinite(secs) || secs < 15 || secs > 600) throw new Error("invalid_watch_interval");
    const intervalMs = secs * 1000; let stop = false; let failures = 0;
    for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { stop = true; log(`${sig}: stopping after current tick`); });
    log(`watch started (${a.repo} issues ${issueList.join(",")}, every ${intervalMs / 1000}s)`);
    while (!stop) {
      try { await main(["resume"], env); for (const issue of issueList) { if (stop) break; await main(["run", "--repo", a.repo, "--issue", String(issue)], env); } failures = 0; }
      catch (e) { failures += 1; log(`watch tick failed (${failures}): ${e.message}`); }
      const wait = Math.min(intervalMs * 2 ** Math.min(failures, 4), 600000); // bounded backoff, never exits on transient errors
      for (let t = 0; t < wait && !stop; t += 1000) await sleep(1000);
    }
    return 0;
  }
  let targets = [];
  if (cmd === "run") {
    const repo = a.repo, issue = Number(a.issue);
    const comments = await deps.gh.listComments(repo, issue);
    const { accepted, rejected } = parseMissions(comments, cfg);
    for (const r of rejected) log(`mission comment ${r.commentId} rejected: ${r.reason}`);
    const repoId = await deps.gh.repoId(repo);
    targets = accepted.filter((m) => !a.comment || String(m.commentId) === String(a.comment)).map((m) => ({ repo, issue, mission: m.mission, op: operationId({ repoId, issue, decision: m.mission.decision, slot: m.mission.slot, revision: m.mission.revision }) }));
  } else if (cmd === "resume") {
    for (const op of store.list()) { const s = store.read(op); if ((!TERMINAL.has(s.status) || !s.reportedAt) && s.mission) targets.push({ repo: s.repo, issue: s.issue, mission: s.mission, op }); }
  } else { console.error("usage: run|resume|status|rearm"); return 2; }

  let code = 0;
  for (const t of targets) {
    const initial = { status: "queued", repo: t.repo, issue: t.issue, mission: t.mission, attempts: 0, costUsd: 0, costKnown: true };
    const claimed = claim(store, t.op, owner, initial, cfg.leaseSec);
    if (claimed.kind !== "new" && claimed.state.mission) { // the dispatched mission is immutable: an edited comment never changes limits, target or acceptance
      if (JSON.stringify(claimed.state.mission) !== JSON.stringify(t.mission)) log(`op ${t.op.slice(0, 8)}: mission text changed after dispatch; keeping the persisted mission (use a new revision to change it)`);
      t.mission = claimed.state.mission;
    }
    log(`op ${t.op.slice(0, 8)}: ${claimed.kind}${claimed.kind === "resume" ? ` (fence ${claimed.state.fence})` : ""}`);
    if (claimed.kind === "duplicate") { log("live lease held by another runner: refusing double execution"); code = Math.max(code, 3); continue; }
    if (claimed.kind === "replay") {
      // Terminal: never re-dispatch; only make sure the receipt exists (crash between finish and report).
      let s = claimed.state;
      if (s.paperclipIssueId) await cfg.pc.patchIssue(s.paperclipIssueId, { status: s.status === "ready-for-CEO" ? "done" : "blocked" }).catch(() => {}); // idempotent: keep Paperclip quiet
      if (!s.reportedAt && s.paperclipIssueId && (s.runIds ?? []).some((r) => !r)) { // repair ids recorded under the old shape
        const ids = (await cfg.pc.runs(s.paperclipIssueId).catch(() => [])).map((r) => r.id ?? r.runId);
        if (ids.length) s = store.withMutex(t.op, () => { const x = store.read(t.op); x.runIds = ids; store.write(t.op, x); return x; });
      }
      if (!s.reportedAt) {
        const rep = await reportOnce({ gh: deps.gh, repo: t.repo, issue: t.issue, st: s, mission: t.mission, runId: `CLAUDE-replay-${t.op.slice(0, 8)}` });
        store.withMutex(t.op, () => { const x = store.read(t.op); x.reportedAt = store.iso(); x.receiptUrl = rep.url ?? x.receiptUrl ?? null; store.write(t.op, x); });
        log(`replay: terminal op, receipt ${rep.posted ? "posted" : "already present"}, no re-dispatch`);
      } else log("replay: terminal op already reported, nothing to do");
      continue;
    }
    // Fail before acquiring a remote lock or mutating a workspace/provider.
    try { assertDispatchBudget(t.mission, cfg.allowPaid); } catch (e) {
      const s = update(store, t.op, claimed.state.fence, { status: "blocked-technical", blocker: e.message, preflightBlocked: true, finishedAt: store.iso() });
      const rep = await reportOnce({ gh: deps.gh, repo: t.repo, issue: t.issue, st: s, mission: t.mission, runId: `PREFLIGHT-${t.op.slice(0, 8)}` });
      update(store, t.op, claimed.state.fence, { reportedAt: store.iso(), receiptUrl: rep.url ?? null });
      code = Math.max(code, 2); continue;
    }
    const lock = await lockCmd(cfg, "acquire", `issue-${t.issue}`, "claude-code-runner", `soonos-${t.op.slice(0, 8)}`);
    if (lock) update(store, t.op, claimed.state.fence, { lock });
    try { const r = await runOperation({ cfg, store, op: t.op, owner, claimed, mission: t.mission, repo: t.repo, issue: t.issue, deps }); log(`op ${t.op.slice(0, 8)} => ${r.status}`); if (r.status === "resumable") code = Math.max(code, 75); }
    finally { if (lock) await lockCmd(cfg, "release", `issue-${t.issue}`, "claude-code-runner", `soonos-${t.op.slice(0, 8)}`).catch((e) => log(`lock release failed: ${e.message}`)); }
  }
  return code;
}

if (import.meta.url === `file://${process.argv[1]}`) main().then((c) => process.exit(c), (e) => { log(`fatal: ${e.stack ?? e.message}`); process.exit(1); });
