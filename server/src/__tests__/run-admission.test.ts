import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { agents, agentWakeupRequests, companies, createDb, heartbeatRuns, issues } from "@paperclipai/db";
import { heartbeatService } from "../services/heartbeat.js";
import { admitQueuedRun, continuousDispatchCompanyIds, continuousDispatchEnabled, normalizeAgentRunLimit, resolveGlobalRunLimit } from "../services/run-admission.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

describe("run admission configuration", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("supports an explicit global capacity without changing the unset default", () => {
    expect(resolveGlobalRunLimit("8")).toBe(8);
    expect(normalizeAgentRunLimit(2)).toBe(2);
    expect(normalizeAgentRunLimit(999)).toBe(50);
  });
  it.each(["", "0", "-1", "NaN", "2.5", "Infinity", "8bad", "9007199254740992"])(
    "fails closed for invalid capacity %j", (value) => expect(() => resolveGlobalRunLimit(value)).toThrow(),
  );
  it("requires explicit capacity and company scope for continuous dispatch", () => {
    vi.stubEnv("PAPERCLIP_MAX_CONCURRENT_RUNS", undefined);
    expect(continuousDispatchEnabled("false")).toBe(false);
    expect(() => continuousDispatchEnabled("true")).toThrow();
    vi.stubEnv("PAPERCLIP_MAX_CONCURRENT_RUNS", "8");
    vi.stubEnv("PAPERCLIP_CONTINUOUS_COMPANY_IDS", "");
    expect(() => continuousDispatchEnabled("true")).toThrow();
    const companyId = randomUUID();
    vi.stubEnv("PAPERCLIP_CONTINUOUS_COMPANY_IDS", companyId);
    expect(continuousDispatchEnabled("true")).toBe(true);
    expect(continuousDispatchCompanyIds(`${companyId}, ${companyId}`)).toEqual([companyId]);
    expect(() => continuousDispatchEnabled("yes")).toThrow();
  });
});

const support = await getEmbeddedPostgresTestSupport();
if (!support.supported && process.env.PAPERCLIP_REQUIRE_POSTGRES_TESTS === "true") {
  throw new Error(`Required PostgreSQL admission tests unavailable: ${support.reason}`);
}
if (!support.supported) console.warn(`Postgres admission tests unavailable: ${support.reason}`);
const describePostgres = support.supported ? describe : describe.skip;

describePostgres("transactional run admission (real PostgreSQL connections)", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let peer: ReturnType<typeof createDb>;
  beforeAll(async () => {
    database = await startEmbeddedPostgresTestDatabase("paperclip-admission-");
    db = createDb(database.connectionString);
    peer = createDb(database.connectionString);
  }, 30_000);
  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.delete(issues);
    await db.delete(heartbeatRuns);
    await db.delete(agentWakeupRequests);
    await db.delete(agents);
    await db.delete(companies);
  });
  afterAll(async () => {
    await db?.$client.end();
    await peer?.$client.end();
    await database?.cleanup();
  });

  async function fixtures(agentCount: number, runsPerAgent: number, limit = 2) {
    const companyId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Admission test", issuePrefix: `T${companyId}` });
    const rows: Array<typeof heartbeatRuns.$inferSelect> = [];
    for (let i = 0; i < agentCount; i++) {
      const agentId = randomUUID();
      await db.insert(agents).values({ id: agentId, companyId, name: `Director ${i}`,
        runtimeConfig: { heartbeat: { maxConcurrentRuns: limit } } });
      rows.push(...await db.insert(heartbeatRuns).values(Array.from({ length: runsPerAgent }, () => ({
        companyId, agentId, status: "queued", invocationSource: "on_demand",
      }))).returning());
    }
    return { companyId, rows };
  }

  it("admits eight overlapping runs, at most two per director, across concurrent clients", async () => {
    const { rows } = await fixtures(4, 4);
    const results = await Promise.all(rows.map((run, index) => admitQueuedRun(index % 2 ? peer : db, run, new Date(), 8)));
    const running = results.filter((run) => run !== null);
    expect(running).toHaveLength(8);
    const counts = new Map<string, number>();
    for (const run of running) counts.set(run.agentId, (counts.get(run.agentId) ?? 0) + 1);
    expect([...counts.values()]).toEqual([2, 2, 2, 2]);
    expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.status, "running"))).toHaveLength(8);
  });

  it("enforces the global limit even when every agent has free slots", async () => {
    const { rows } = await fixtures(4, 2);
    const results = await Promise.all(rows.map((run, index) => admitQueuedRun(index % 2 ? peer : db, run, new Date(), 3)));
    expect(results.filter(Boolean)).toHaveLength(3);
  });

  it("claims an identical queued run exactly once", async () => {
    const { rows } = await fixtures(1, 1, 50);
    const results = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      admitQueuedRun(index % 2 ? peer : db, rows[0], new Date(), 8)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("leaves denied work durable and admits it after a slot is released", async () => {
    const { rows } = await fixtures(2, 1);
    expect(await admitQueuedRun(db, rows[0], new Date(), 1)).not.toBeNull();
    expect(await admitQueuedRun(peer, rows[1], new Date(), 1)).toBeNull();
    await db.update(heartbeatRuns).set({ status: "succeeded" }).where(eq(heartbeatRuns.id, rows[0].id));
    expect(await admitQueuedRun(peer, rows[1], new Date(), 1)).not.toBeNull();
  });

  it("rechecks company pause, agent pause and changed capacity inside admission", async () => {
    const { companyId, rows } = await fixtures(1, 2);
    await db.update(companies).set({ status: "paused" }).where(eq(companies.id, companyId));
    expect(await admitQueuedRun(peer, rows[0], new Date(), 8)).toBeNull();
    await db.update(companies).set({ status: "active" }).where(eq(companies.id, companyId));
    await db.update(agents).set({ status: "paused" }).where(eq(agents.id, rows[0].agentId));
    expect(await admitQueuedRun(peer, rows[0], new Date(), 8)).toBeNull();
    await db.update(agents).set({ status: "idle", runtimeConfig: { heartbeat: { maxConcurrentRuns: 1 } } })
      .where(eq(agents.id, rows[0].agentId));
    expect(await admitQueuedRun(peer, rows[0], new Date(), 8)).not.toBeNull();
    expect(await admitQueuedRun(db, rows[1], new Date(), 8)).toBeNull();
  });

  it("cannot claim a cancelled or foreign-company run", async () => {
    const { rows } = await fixtures(1, 1);
    expect(await admitQueuedRun(peer, { ...rows[0], companyId: randomUUID() }, new Date(), 8)).toBeNull();
    await db.update(heartbeatRuns).set({ status: "cancelled" }).where(eq(heartbeatRuns.id, rows[0].id));
    expect(await admitQueuedRun(db, rows[0], new Date(), 8)).toBeNull();
  });

  it("queues unstarted assigned TODO once while excluding blocked, attempted and foreign-company work", async () => {
    const { companyId, rows } = await fixtures(1, 1);
    const foreign = await fixtures(1, 1);
    await db.update(heartbeatRuns).set({ status: "running" }).where(eq(heartbeatRuns.id, rows[0].id));
    const newIssue = (status: string, company = companyId, agentId = rows[0].agentId) => ({
      id: randomUUID(), companyId: company, assigneeAgentId: agentId, title: "Existing assigned work", status,
    });
    const fresh = newIssue("todo");
    const attempted = newIssue("todo");
    const legacyAttempted = newIssue("todo");
    await db.insert(issues).values([fresh, attempted, legacyAttempted, newIssue("blocked"), newIssue("todo", foreign.companyId, foreign.rows[0].agentId)]);
    await db.insert(heartbeatRuns).values([
      { companyId, agentId: rows[0].agentId, status: "succeeded", contextSnapshot: { issueId: attempted.id } },
      { companyId, agentId: rows[0].agentId, status: "succeeded", contextSnapshot: { taskId: legacyAttempted.id } },
    ]);
    vi.stubEnv("PAPERCLIP_MAX_CONCURRENT_RUNS", "1");
    vi.stubEnv("PAPERCLIP_CONTINUOUS_DISPATCH", "true");
    vi.stubEnv("PAPERCLIP_CONTINUOUS_COMPANY_IDS", companyId);
    const first = heartbeatService(db);
    const second = heartbeatService(peer);
    await Promise.all([first.resumeQueuedRuns(), second.resumeQueuedRuns()]);
    await first.resumeQueuedRuns();
    const wakes = await db.select().from(agentWakeupRequests);
    expect(wakes).toHaveLength(1);
    expect(wakes[0].idempotencyKey).toBe(`continuous-initial:${fresh.id}`);
    const runs = await db.select().from(heartbeatRuns);
    expect(runs.filter((run) => run.contextSnapshot?.issueId === fresh.id)).toHaveLength(1);
  });
});
