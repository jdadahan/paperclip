// SOONOS autonomous runner — GitHub mission -> Paperclip claude_local adapter -> verified receipt.
// No new infrastructure: GitHub is the mission/receipt channel, Paperclip (existing adapters,
// heartbeat, retry and session resume) executes, a local state dir persists the lease.
// Contract: soonos-company PROTOCOL.md §3-§4, GITHUB-FIRST-DISPATCH-CONTRACT.md, djmxr #104/#127.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

export const TERMINAL = new Set(["ready-for-CEO", "done", "blocked-approval", "blocked-technical"]);
export const MISSION_MARKER = "<!-- soonos-mission:v1 -->";
const ACCEPTANCE_ALLOW = new Set(["node", "npm", "pnpm", "python3", "pytest"]);
const ACCEPTANCE_FORBIDDEN_ARGS = new Set(["-e", "--eval", "-p", "--print", "-c", "exec", "dlx", "x", "-r", "--require", "--import", "--loader", "--experimental-loader"]);
const DEFAULT_PROTECTED = ["package.json", "package-lock.json", "pnpm-lock.yaml"];
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// Agent-controlled text must never be able to reopen a marker (mission or receipt) or break out of a code fence.
export const sanitize = (t) => String(t ?? "").replace(/<!--/g, "<\u200b!--").replace(/-->/g, "--\u200b>").replace(/`{3,}/g, "``\u200b`");
export class SupersededError extends Error {}
export class UnavailableError extends Error {}

// ---- identity -----------------------------------------------------------------------------
// operation_id derives from repository ID, issue, approved decision, approved slot and revision
// (never from a caller-chosen random id), per the dispatch contract.
export function operationId({ repoId, issue, decision, slot, revision }) {
  const canonical = JSON.stringify(["soonos-op/v1", String(repoId), Number(issue), String(decision), String(slot), Number(revision)]);
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

// ---- mission parsing and authorization ------------------------------------------------------
// A mission is only accepted from an allow-listed author, with a target inside an allowed root and
// a whitelisted acceptance command. Text read from GitHub never grants more than this.
export function parseMissions(comments, { allowedAuthors, allowedRoots }) {
  const accepted = [];
  const rejected = [];
  for (const c of comments) {
    const body = c.body ?? "";
    if (!body.includes(MISSION_MARKER)) continue;
    if (body.includes("soonos-receipt") || !body.trimStart().startsWith(MISSION_MARKER)) { rejected.push({ commentId: c.id, reason: "not_a_mission_comment" }); continue; }
    const reject = (reason) => rejected.push({ commentId: c.id, reason });
    if (!allowedAuthors.includes(c.user?.login)) { reject(`author_not_allowed:${c.user?.login}`); continue; }
    if (!["OWNER", "MEMBER", "COLLABORATOR"].includes(c.author_association)) { reject(`association_not_allowed:${c.author_association}`); continue; }
    const m = /```json\s*\n([\s\S]*?)\n```/.exec(body.slice(body.indexOf(MISSION_MARKER)));
    if (!m) { reject("no_json_block"); continue; }
    let raw;
    try { raw = JSON.parse(m[1]); } catch { reject("invalid_json"); continue; }
    const problem = validateMission(raw, allowedRoots);
    if (problem) { reject(problem); continue; }
    accepted.push({ commentId: c.id, author: c.user.login, mission: normalizeMission(raw) });
  }
  return { accepted, rejected };
}

function validateMission(r, allowedRoots) {
  for (const k of ["decision", "slot", "title", "task"]) if (typeof r[k] !== "string" || !r[k].trim()) return `missing:${k}`;
  if (!Number.isInteger(r.revision) || r.revision < 1) return "bad_revision";
  const cap = r.limits?.maxCostUsd;
  if (cap !== undefined && (typeof cap !== "number" || !Number.isFinite(cap) || cap < 0)) return "bad_cost_limit";
  const cwd = r.target?.cwd;
  if (typeof cwd !== "string" || !path.isAbsolute(cwd)) return "bad_target_cwd";
  const resolved = real(cwd);
  if (!allowedRoots.map(real).some((root) => resolved === root || resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep))) return "target_outside_allowed_roots";
  const argv = r.acceptance?.argv;
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === "string")) return "bad_acceptance";
  if (!ACCEPTANCE_ALLOW.has(argv[0])) return `acceptance_command_not_allowed:${argv[0]}`;
  if (argv.slice(1).some((a) => ACCEPTANCE_FORBIDDEN_ARGS.has(a))) return "acceptance_arg_not_allowed";
  return null;
}

function normalizeMission(r) {
  const l = r.limits ?? {};
  return {
    decision: r.decision, slot: r.slot, revision: r.revision, title: r.title, task: r.task,
    target: { cwd: real(r.target.cwd) },
    acceptance: { argv: r.acceptance.argv, protectedPaths: [...new Set([...DEFAULT_PROTECTED, ...(r.acceptance.protectedPaths ?? [])])] },
    limits: {
      maxAttempts: Math.min(Math.max(Number(l.maxAttempts) || 3, 1), 5),
      maxCostUsd: Math.min(l.maxCostUsd ?? 0, 5),
      maxMinutes: Math.min(Math.max(Number(l.maxMinutes) || 20, 1), 60),
    },
  };
}

// ---- persistent state, lease and fencing ---------------------------------------------------------
export class StateStore {
  constructor(dir, now = () => Date.now()) { this.dir = dir; this.now = now; fs.mkdirSync(dir, { recursive: true }); }
  file(op) { return path.join(this.dir, `${op}.json`); }
  read(op) { try { return JSON.parse(fs.readFileSync(this.file(op), "utf8")); } catch (e) { if (e.code === "ENOENT") return null; throw e; } }
  list() { return fs.readdirSync(this.dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)); }
  write(op, state) { // atomic: tmp + fsync + rename
    const tmp = `${this.file(op)}.${process.pid}.tmp`;
    const fd = fs.openSync(tmp, "w");
    try { fs.writeSync(fd, JSON.stringify(state, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, this.file(op));
  }
  // Cross-process mutex (mkdir is atomic). A mutex older than 15s is a crashed holder and is broken.
  withMutex(op, fn) {
    const m = `${this.file(op)}.mutex`;
    for (let i = 0; i < 200; i++) {
      try { fs.mkdirSync(m); break; } catch (e) {
        if (e.code !== "EEXIST") throw e;
        try { if (this.now() - fs.statSync(m).mtimeMs > 15000) fs.rmdirSync(m); } catch { /* raced */ }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
        if (i === 199) throw new Error("mutex_timeout");
      }
    }
    try { return fn(); } finally { try { fs.rmdirSync(m); } catch { /* ignore */ } }
  }
  iso() { return new Date(this.now()).toISOString(); }
}

// claim: new | resume (own crashed run or expired foreign lease, fence+1) | duplicate (live lease) | replay (terminal).
export function claim(store, op, owner, initial, leaseSec) {
  return store.withMutex(op, () => {
    const s = store.read(op);
    if (!s) {
      const state = { ...initial, op, owner, fence: 1, resumes: 0, heartbeatAt: store.iso(), createdAt: store.iso() };
      store.write(op, state);
      return { kind: "new", state };
    }
    if (TERMINAL.has(s.status)) return { kind: "replay", state: s };
    const age = store.now() - Date.parse(s.heartbeatAt);
    if (s.owner !== owner && age < leaseSec * 1000) return { kind: "duplicate", state: s };
    s.fence += 1; s.resumes += 1; s.owner = owner; s.heartbeatAt = store.iso();
    s.resumedAt = store.iso();
    store.write(op, s);
    return { kind: "resume", state: s };
  });
}

// Every write by a runner goes through here; a runner whose fence is stale is superseded and must stop.
export function update(store, op, fence, patch) {
  return store.withMutex(op, () => {
    const s = store.read(op);
    if (!s || s.fence !== fence) throw new SupersededError(`fence ${fence} superseded by ${s?.fence}`);
    Object.assign(s, typeof patch === "function" ? patch(s) : patch, { heartbeatAt: store.iso() });
    store.write(op, s);
    return s;
  });
}

// ---- Paperclip client (existing REST API; existing claude_local adapter does the execution) ------
export function paperclipClient({ baseUrl, companyId, agentId, fetchImpl = fetch, headers = {} }) {
  const call = async (method, p, body) => {
    let res;
    try {
      res = await fetchImpl(`${baseUrl}/api${p}`, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
    } catch (e) { throw new UnavailableError(`paperclip_unreachable:${e.cause?.code ?? e.message}`); }
    if (res.status >= 500) throw new UnavailableError(`paperclip_${res.status}`);
    const text = await res.text();
    if (!res.ok) throw new Error(`paperclip_${res.status}:${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  return {
    agentId, companyId,
    createIssue: (b) => call("POST", `/companies/${companyId}/issues`, { ...b, assigneeAgentId: agentId, status: "todo" }),
    findIssue: async (marker) => (await call("GET", `/companies/${companyId}/issues?q=${encodeURIComponent(marker)}`))?.find?.((i) => `${i.title}\n${i.description ?? ""}`.includes(marker)) ?? null,
    getIssue: (id) => call("GET", `/issues/${id}`),
    patchIssue: (id, b) => call("PATCH", `/issues/${id}`, b),
    comments: (id) => call("GET", `/issues/${id}/comments`),
    runs: (id) => call("GET", `/issues/${id}/runs`),
    cancelRun: (id) => call("POST", `/heartbeat-runs/${id}/cancel`, {}),
    wake: (b) => call("POST", `/agents/${agentId}/wakeup`, { source: "automation", triggerDetail: "system", ...b }),
  };
}

// ---- git + acceptance (independent verification, minimal environment, no secrets) ----------------
const cleanEnv = () => ({ PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C" });
export async function git(cwd, ...args) { return (await execFileP("git", ["-C", cwd, ...args], { env: cleanEnv() })).stdout.trim(); }

export async function prepareTarget(mission, op) {
  const cwd = mission.target.cwd;
  if (await git(cwd, "status", "--porcelain", "--untracked-files=no")) throw new Error("target_has_tracked_changes");
  const baseSha = await git(cwd, "rev-parse", "HEAD");
  const branch = `soonos/${op.slice(0, 8)}`;
  await git(cwd, "checkout", "-B", branch);
  return { baseSha, branch };
}

export async function verifyAcceptance(mission, state) {
  const cwd = mission.target.cwd;
  const out = { pass: false, commits: 0, protectedTouched: [], strayFiles: [], testExit: null, tail: "" };
  try {
    out.commits = Number(await git(cwd, "rev-list", "--count", `${state.baseSha}..HEAD`));
    const changed = (await git(cwd, "diff", "--name-only", "--no-renames", state.baseSha, "HEAD")).split("\n").filter(Boolean);
    out.protectedTouched = changed.filter((f) => mission.acceptance.protectedPaths.some((p) => f === p || (p.endsWith("/") && f.startsWith(p))));
    // The verdict is about HEAD of the mission branch: wrong branch or dirty tracked files cannot pass.
    out.branchOk = (await git(cwd, "rev-parse", "--abbrev-ref", "HEAD")) === state.branch;
    out.cleanTracked = (await git(cwd, "status", "--porcelain", "--untracked-files=no")) === "";
    out.strayFiles = (await git(cwd, "status", "--porcelain", "--untracked-files=all")).split("\n").filter((l) => l.startsWith("??")).map((l) => l.slice(3));
    out.headSha = await git(cwd, "rev-parse", "HEAD");
    const [cmd, ...args] = mission.acceptance.argv;
    try { const r = await execFileP(cmd, args, { cwd, env: cleanEnv(), timeout: 120000, maxBuffer: 4e6 }); out.testExit = 0; out.tail = r.stdout.split("\n").slice(-12).join("\n"); }
    catch (e) { out.testExit = e.code ?? 1; out.tail = `${e.stdout ?? ""}${e.stderr ?? ""}`.split("\n").slice(-12).join("\n"); }
    out.pass = out.commits > 0 && out.testExit === 0 && out.protectedTouched.length === 0 && out.branchOk && out.cleanTracked;
  } catch (e) { out.tail = `acceptance_error:${e.message}`; }
  return out;
}

// ---- dispatch + supervision -------------------------------------------------------------------------
export const issueMarker = (op) => `[soonos-op:${op}]`;
const APPROVAL_RE = /(requires?|needs?|waiting (for|on)|pending|blocked (by|on)).{0,60}(approval|permission|approve)|please approve|approve the pending/i;

export function buildPaperclipDescription(mission, op, state) {
  return [
    `${issueMarker(op)} Mission GitHub ${state.repo}#${state.issue} (decision ${mission.decision}, slot ${mission.slot}, rev ${mission.revision}).`,
    "", mission.task, "",
    "Rules (enforced by the supervisor, not by you):",
    `- Work only inside ${mission.target.cwd}, on the already checked-out branch ${state.branch}. Commit your work there.`,
    `- Acceptance is verified independently by the supervisor: ${mission.acceptance.argv.join(" ")} must exit 0 with at least one new commit.`,
    mission.acceptance.protectedPaths.length ? `- Never modify: ${mission.acceptance.protectedPaths.join(", ")}.` : "",
    "- Do NOT call the Paperclip API, do not create helper/status scripts, do not close or update this issue. Stop after committing; the supervisor reports and closes.",
    "- If you need a permission you do not have, say so in one comment and stop. Do not retry a refused action.",
  ].filter((l) => l !== "").join("\n");
}

export function assertDispatchBudget(mission, allowPaid = false) {
  const cap = mission?.limits?.maxCostUsd;
  if (typeof cap !== "number" || !Number.isFinite(cap) || cap < 0) throw new Error("invalid_cost_limit");
  if (cap === 0) throw new Error("zero_spend_adapter_unverified");
  if (allowPaid !== true) throw new Error("positive_budget_not_authorized");
}

export async function supervise(ctx) {
  assertDispatchBudget(ctx.mission, ctx.allowPaid);
  const { store, op, fence, mission, pc, deps, log } = ctx;
  const t = { tickMs: 5000, retryGraceSec: 45, maxNetFailures: 6, ...ctx.timing };
  let netFail = 0, passStreak = 0, backoff = 0;
  const finish = async (status, extra) => {
    const id = update(store, op, fence, {}).paperclipIssueId; // fence check BEFORE any side effect: a superseded runner must not touch the new owner's issue/runs
    // Stop Paperclip's own continuation/retry machinery before anything else: no spend after a verdict.
    if (id) await pc.patchIssue(id, { status: status === "ready-for-CEO" ? "done" : "blocked" }).catch((e) => log(`paperclip close failed: ${e.message}`));
    return update(store, op, fence, { status, finishedAt: store.iso(), ...extra });
  };
  for (;;) {
    let st = update(store, op, fence, {});
    let runs;
    try { runs = await pc.runs(st.paperclipIssueId); netFail = 0; } catch (e) {
      if (!(e instanceof UnavailableError)) throw e;
      if (++netFail >= t.maxNetFailures) throw e; // leaves state non-terminal: the next start resumes it
      log(`paperclip unavailable (${netFail}/${t.maxNetFailures}): ${e.message}`);
      await deps.sleep(Math.min(t.tickMs * 2 ** netFail, 60000)); continue;
    }
    const since = st.rearmedAt ? Date.parse(st.rearmedAt) : 0; // after a rearm only the new budget window counts
    runs = runs.map((r) => ({ ...r, id: r.id ?? r.runId })).filter((r) => Date.parse(r.createdAt ?? r.startedAt) >= since);
    runs.sort((a, b) => Date.parse(a.createdAt ?? a.startedAt) - Date.parse(b.createdAt ?? b.startedAt));
    const active = runs.filter((r) => ["queued", "running"].includes(r.status));
    const last = runs[runs.length - 1];
    // Fail closed: a finished run without a reported cost is charged at the per-run ceiling, never at $0.
    const ceiling = mission.limits.maxCostUsd / mission.limits.maxAttempts;
    const finishedUnknown = runs.filter((r) => !["queued", "running"].includes(r.status) && r.usageJson?.costUsd == null && r.status !== "cancelled").length;
    const cost = runs.reduce((n, r) => n + (Number(r.usageJson?.costUsd) || 0), 0) + finishedUnknown * ceiling;
    const costKnown = finishedUnknown === 0;
    st = update(store, op, fence, { attempts: runs.length, costUsd: Number(cost.toFixed(4)), costKnown, lastRunId: last?.id ?? null, runIds: runs.map((r) => r.id) });
    const cancelActive = async () => { for (const r of active) await pc.cancelRun(r.id).catch(() => {}); };

    if (runs.length > mission.limits.maxAttempts) { await cancelActive(); return finish("blocked-technical", { blocker: `max_attempts_exceeded:${runs.length}` }); }
    if (cost > mission.limits.maxCostUsd) { await cancelActive(); return finish("blocked-technical", { blocker: `cost_cap_exceeded:${cost.toFixed(2)}>${mission.limits.maxCostUsd}` }); }
    if (deps.now() - Date.parse(st.dispatchedAt) > mission.limits.maxMinutes * 60000) { await cancelActive(); return finish("blocked-technical", { blocker: "time_cap_exceeded" }); }

    // 1) Verify acceptance FIRST: only an independent check decides whether work is really incomplete.
    if (runs.length > 0) {
      update(store, op, fence, {}); // heartbeat before a long check; lease (default 180s) outlives the 120s acceptance timeout
      const acc = await deps.acceptance(mission, st);
      update(store, op, fence, { lastAcceptance: { pass: acc.pass, commits: acc.commits, testExit: acc.testExit, at: store.iso() } });
      if (acc.pass) {
        passStreak += 1;
        if (!active.length || passStreak >= 2) { await cancelActive(); return finish("ready-for-CEO", { acceptance: acc }); }
        await deps.sleep(t.tickMs); continue;
      }
      passStreak = 0;
      // 2) Not accepted. A refused/needed permission is never auto-retried.
      const agentComments = (await pc.comments(st.paperclipIssueId).catch(() => [])).filter((c) => Date.parse(c.createdAt ?? 0) >= since);
      const lastAgent = [...agentComments].reverse().find((c) => c.authorType === "agent");
      const denied = runs.some((r) => (r.resultJson?.permission_denials?.length ?? 0) > 0); // structured signal from Claude Code
      if (denied || (lastAgent && APPROVAL_RE.test(lastAgent.body))) { await cancelActive(); return finish("blocked-approval", { blocker: denied ? "claude_permission_denied" : "agent_requested_permission", acceptance: acc }); }
      // 3) Idle and unfinished: let Paperclip's own scheduled retry run first, then wake once per attempt (idempotent).
      if (!active.length) {
        const idleSec = (deps.now() - Date.parse(last.finishedAt ?? last.createdAt)) / 1000;
        if (["cancelled"].includes(last.errorCode)) return finish("blocked-technical", { blocker: "run_cancelled", acceptance: acc });
        if (last.errorCode === "budget_blocked" || last.errorCode === "agent_not_invokable") return finish("blocked-technical", { blocker: last.errorCode, acceptance: acc });
        if (runs.length >= mission.limits.maxAttempts) return finish("blocked-technical", { blocker: `max_attempts:${runs.length}`, acceptance: acc });
        if (idleSec > t.retryGraceSec) {
          const key = `${op}:attempt:${runs.length + 1}`;
          const sent = (st.wakeups ?? []).find((w) => w.key === key);
          if (!sent) {
            await pc.wake({ reason: `acceptance_not_met: ${acc.tail.slice(-400)}`, payload: { issueId: st.paperclipIssueId }, idempotencyKey: key });
            update(store, op, fence, (s) => ({ wakeups: [...(s.wakeups ?? []), { key, at: store.iso() }] }));
            log(`woke agent (${key})`);
          } else if (deps.now() - Date.parse(sent.at) > t.retryGraceSec * 2000) {
            return finish("blocked-technical", { blocker: `wake_not_honoured:${key}`, acceptance: acc }); // never spam a wake
          }
        }
      }
    }
    await deps.sleep(t.tickMs + backoff);
  }
}

export async function dispatch(ctx) {
  assertDispatchBudget(ctx.mission, ctx.allowPaid);
  const { store, op, fence, mission, pc, log } = ctx;
  let st = update(store, op, fence, {});
  if (st.paperclipIssueId) return st; // already dispatched (resume): never create a second issue
  const existing = await pc.findIssue(issueMarker(op)); // state lost between create and persist -> rediscover
  const issue = existing ?? await pc.createIssue({ title: `${issueMarker(op)} ${mission.title}`, description: buildPaperclipDescription(mission, op, st), priority: "high",
    // The mission, not the shared agent profile, decides where the adapter runs and how long it may run.
    assigneeAdapterOverrides: { adapterConfig: { cwd: mission.target.cwd, maxTurnsPerRun: 25, timeoutSec: Math.min(mission.limits.maxMinutes * 60, 600) } } });
  log(`paperclip issue ${issue.identifier ?? issue.id} ${existing ? "(rediscovered)" : "(created, agent woken by assignment)"}`);
  return update(store, op, fence, { paperclipIssueId: issue.id, paperclipIdentifier: issue.identifier ?? null, status: "running", dispatchedAt: store.iso() });
}

// ---- receipts back to GitHub (idempotent) and CoS pointer -----------------------------------------------
export function renderReceipt(st, mission, accept, { runId }) {
  if (st.preflightBlocked) return [
    `<!-- soonos-receipt op=${st.op} status=${st.status} at=${st.finishedAt} -->`,
    `### ${sanitize(mission.title)} — blocage avant exécution`,
    `Mission : ${sanitize(st.repo)}#${st.issue} · **CTO NON DÉMARRÉ**`,
    `Motif : ${sanitize(st.blocker)}. Aucun lancement ni appel fournisseur.`,
    "Prochaine action : valider l’exécuteur autorisé et sa facturation avant toute reprise.",
  ].join("\n");
  const a = st.acceptance ?? accept ?? {};
  const verdict = { "ready-for-CEO": "VÉRIFIÉ — prêt pour validation CEO (aucun merge/déploiement effectué)", "blocked-approval": "BLOQUÉ — permission requise (non relancé automatiquement)", "blocked-technical": "BLOQUÉ — technique" }[st.status] ?? st.status;
  const durSec = Math.round((Date.parse(st.finishedAt) - Date.parse(st.dispatchedAt)) / 1000);
  return [
    `<!-- soonos-receipt op=${st.op} status=${st.status} at=${st.finishedAt} -->`,
    `### ${runId} — ${sanitize(mission.title)} — reçu opérationnel`,
    `Agent/runtime : Claude Code via adaptateur Paperclip claude_local (runner SOONOS)  Mission : ${st.repo}#${st.issue}  Verrou : ${st.lock ?? "n/a"}`,
    `Opération : \`${st.op}\` (décision ${mission.decision}, slot ${mission.slot}, rev ${mission.revision})  Statut : **${verdict}**`,
    "",
    "**Fait (avec preuves)**",
    `- Branche cible \`${st.branch}\`, base \`${st.baseSha?.slice(0, 12)}\`, HEAD \`${a.headSha?.slice(0, 12) ?? "?"}\` (${a.commits ?? "?"} commit(s)).`,
    `- Recette indépendante \`${mission.acceptance.argv.join(" ")}\` : exit ${a.testExit ?? "?"}.`,
    "```", sanitize((a.tail ?? "").trim().slice(-900)), "```",
    `- Fichiers de test protégés modifiés : ${a.protectedTouched?.length ? sanitize(a.protectedTouched.join(", ")) : "aucun"}. Fichiers parasites non suivis : ${a.strayFiles?.length ? sanitize(a.strayFiles.join(", ")) : "aucun"}.`,
    `- Issue Paperclip ${st.paperclipIdentifier ?? st.paperclipIssueId} ; runs (${st.attempts}) : ${(st.runIds ?? []).filter(Boolean).map((r) => r.slice(0, 8)).join(", ")}.`,
    `- Tentatives ${st.attempts}/${mission.limits.maxAttempts} ; reprises du superviseur : ${st.resumes} ; réveils idempotents : ${(st.wakeups ?? []).length} ; durée ${durSec}s ; coût ${st.costKnown ? `$${st.costUsd} (plafond $${mission.limits.maxCostUsd})` : `inconnu (partiel $${st.costUsd})`}.`,
    `- Relances CEO nécessaires : 0.`,
    "",
    `**Non vérifié / limites** : exécution locale isolée ; aucun merge, déploiement ni appel hors périmètre. Reçu rapporté par l'exécutant, pas une validation indépendante.`,
    `**Blocages** : ${sanitize(st.blocker ?? "aucun")}`,
    `**Décision CEO requise** : ${st.status === "ready-for-CEO" ? "oui — revue/merge de la branche" : st.status === "blocked-approval" ? "oui — permission demandée par l'agent" : "non — diagnostic technique requis"}`,
    `**Prochaine action et propriétaire** : ${st.status === "ready-for-CEO" ? "CTO — QA indépendante sur le HEAD ci-dessus" : "CTO — diagnostiquer le blocage puis \`--rearm\`"}`,
  ].join("\n");
}

export async function reportOnce({ gh, repo, issue, st, mission, runId }) {
  const marker = `<!-- soonos-receipt op=${st.op} status=${st.status} at=${st.finishedAt} -->`;
  const me = gh.login ? await gh.login() : null; // only the runner's own comments can count as "already posted"
  const comments = await gh.listComments(repo, issue);
  if (comments.some((c) => (c.body ?? "").trimStart().startsWith(marker) && (!me || c.user?.login === me))) return { posted: false, reason: "already_posted" };
  const body = renderReceipt(st, mission, st.acceptance, { runId });
  const posted = await gh.postComment(repo, issue, body);
  return { posted: true, url: posted?.html_url };
}
