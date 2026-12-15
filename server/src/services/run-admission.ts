import { and, eq, sql } from "drizzle-orm";
import { agents, companies, heartbeatRuns, type Db } from "@paperclipai/db";
import { AGENT_DEFAULT_MAX_CONCURRENT_RUNS } from "@paperclipai/shared";

/** Unset preserves the existing deployment's capacity; invalid configuration fails closed. */
export function resolveGlobalRunLimit(value = process.env.PAPERCLIP_MAX_CONCURRENT_RUNS): number | null {
  if (value === undefined) return null;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error("PAPERCLIP_MAX_CONCURRENT_RUNS must be a positive safe integer");
  }
  return Number(value);
}

export function normalizeAgentRunLimit(value: unknown): number {
  const parsed = typeof value === "number" && Number.isFinite(value)
    ? Math.floor(value)
    : AGENT_DEFAULT_MAX_CONCURRENT_RUNS;
  return Math.max(1, Math.min(50, parsed));
}

export function continuousDispatchEnabled(value = process.env.PAPERCLIP_CONTINUOUS_DISPATCH): boolean {
  if (value === undefined || value === "false") return false;
  if (value !== "true") throw new Error("PAPERCLIP_CONTINUOUS_DISPATCH must be true or false");
  if (resolveGlobalRunLimit() === null) {
    throw new Error("Continuous dispatch requires PAPERCLIP_MAX_CONCURRENT_RUNS");
  }
  continuousDispatchCompanyIds();
  return true;
}

export function continuousDispatchCompanyIds(value = process.env.PAPERCLIP_CONTINUOUS_COMPANY_IDS): string[] {
  const ids = [...new Set((value ?? "").split(",").map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0 || ids.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
    throw new Error("Continuous dispatch requires an explicit UUID allowlist in PAPERCLIP_CONTINUOUS_COMPANY_IDS");
  }
  return ids;
}

/**
 * The advisory lock is shared by every server connected to this database. It protects
 * count + claim, unlike the process-local start mutex. Never hold it during adapter I/O.
 * Existing permission, budget, dependency and workspace gates must run before admission.
 */
export async function admitQueuedRun(
  db: Db,
  run: Pick<typeof heartbeatRuns.$inferSelect, "id" | "companyId" | "agentId">,
  now: Date,
  globalLimit = resolveGlobalRunLimit(),
) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(728193, 1)`);
    // Lock the policy rows too: a concurrent pause/config update must serialize
    // with admission, so a committed pause cannot be missed by a stale snapshot.
    const [company] = await tx.select({ status: companies.status }).from(companies)
      .where(eq(companies.id, run.companyId)).for("update");
    if (!company || company.status !== "active") return null;
    const [agent] = await tx.select({ status: agents.status, runtimeConfig: agents.runtimeConfig })
      .from(agents).where(and(eq(agents.id, run.agentId), eq(agents.companyId, run.companyId))).for("update");
    if (!agent || ["paused", "terminated", "pending_approval"].includes(agent.status)) return null;
    const heartbeat = agent.runtimeConfig.heartbeat;
    const agentLimit = normalizeAgentRunLimit(
      heartbeat && typeof heartbeat === "object" ? (heartbeat as Record<string, unknown>).maxConcurrentRuns : undefined,
    );
    const [counts] = await tx.select({
      global: sql<number>`count(*)`,
      agent: sql<number>`count(*) filter (where ${heartbeatRuns.agentId} = ${run.agentId})`,
    }).from(heartbeatRuns).where(eq(heartbeatRuns.status, "running"));
    if (Number(counts.agent) >= agentLimit || (globalLimit !== null && Number(counts.global) >= globalLimit)) return null;
    const [claimed] = await tx.update(heartbeatRuns).set({
      status: "running",
      startedAt: sql`coalesce(${heartbeatRuns.startedAt}, ${now.toISOString()}::timestamptz)`,
      updatedAt: now,
    }).where(and(
      eq(heartbeatRuns.id, run.id), eq(heartbeatRuns.companyId, run.companyId),
      eq(heartbeatRuns.agentId, run.agentId), eq(heartbeatRuns.status, "queued"),
    )).returning();
    return claimed ?? null;
  });
}
