import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { companies, createDb, issueRelations, issues } from "@paperclipai/db";
import { issueService } from "../services/issues.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

const support = await getEmbeddedPostgresTestSupport();
if (!support.supported && process.env.PAPERCLIP_REQUIRE_POSTGRES_TESTS === "true") {
  throw new Error(`Required blocking graph PostgreSQL tests cannot run: ${support.reason ?? "unsupported host"}`);
}
const databaseTests = support.supported ? describe : describe.skip;
if (!support.supported) console.warn(`Blocking graph concurrency tests skipped: ${support.reason}`);

databaseTests("company-scoped blocking graph concurrency", () => {
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let svc: ReturnType<typeof issueService>;
  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-blocking-graph-race-");
    db = createDb(tempDb.connectionString);
    svc = issueService(db);
  }, 20_000);
  afterAll(async () => { await tempDb?.cleanup(); });

  async function seed() {
    const companyId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Graph race test", issuePrefix: `T${companyId.replaceAll("-", "").slice(0, 8)}` });
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await db.insert(issues).values(ids.map((id, index) => ({ id, companyId, title: `Node ${index}`, status: "todo" })));
    return { companyId, ids };
  }

  it("rejects a cycle formed by concurrent edges with disjoint endpoints", async () => {
    const { companyId, ids: [a, b, c, d] } = await seed();
    await svc.update(c!, { blockedByIssueIds: [b!] });
    await svc.update(a!, { blockedByIssueIds: [d!] });
    // Hold A -> B uncommitted while another transaction attempts C -> D.
    // Each edit alone looks acyclic, and the endpoint row locks are disjoint.
    let ready!: () => void;
    const firstReady = new Promise<void>((resolve) => { ready = resolve; });
    let release!: () => void;
    const releaseFirst = new Promise<void>((resolve) => { release = resolve; });
    const first = db.transaction(async (tx) => {
      await svc.update(b!, { blockedByIssueIds: [a!] }, tx);
      ready();
      await releaseFirst;
    });
    await firstReady;
    const second = svc.update(d!, { blockedByIssueIds: [c!] }).then(
      () => ({ accepted: true, error: null }),
      (error: unknown) => ({ accepted: false, error }),
    );
    try {
      await Promise.race([second, new Promise((resolve) => setTimeout(resolve, 250))]);
    } finally {
      release();
    }
    await first;
    const result = await second;
    expect(result.accepted).toBe(false);
    expect(result.error).toMatchObject({ status: 422, message: "Blocking relations cannot contain cycles" });
    const edges = await db.select().from(issueRelations).where(eq(issueRelations.companyId, companyId));
    expect(edges).toHaveLength(3);
  });

  it("preserves both blockers when two child helpers append concurrently", async () => {
    const { ids: [parent] } = await seed();
    const results = await Promise.all([
      svc.createChild(parent!, { title: "First child", status: "todo", blockParentUntilDone: true }),
      svc.createChild(parent!, { title: "Second child", status: "todo", blockParentUntilDone: true }),
    ]);
    const relations = await svc.getRelationSummaries(parent!);
    expect(relations.blockedBy.map((row) => row.id).sort()).toEqual(results.map((row) => row.issue.id).sort());
  });

  it("does not serialize edits in different companies", async () => {
    const left = await seed();
    const right = await seed();
    let ready!: () => void;
    const locked = new Promise<void>((resolve) => { ready = resolve; });
    let release!: () => void;
    const releaseLock = new Promise<void>((resolve) => { release = resolve; });
    const holding = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`paperclip:issue-blockers:${left.companyId}`}, 0))`);
      ready();
      await releaseLock;
    });
    await locked;
    try {
      await expect(svc.update(right.ids[1]!, { blockedByIssueIds: [right.ids[0]!] })).resolves.toBeTruthy();
    } finally {
      release();
      await holding;
    }
  });
});
