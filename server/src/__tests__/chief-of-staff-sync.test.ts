import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { companies, createDb, documents, issues } from "@paperclipai/db";
import { eq } from "drizzle-orm";
import { documentService } from "../services/documents.js";
import { commandCenterService } from "../services/command-center.js";
import { chiefOfStaffSyncService, dueServerSlot, mergeServerReport } from "../services/chief-of-staff-sync.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

it("preserves operator prose and fails closed on malformed managed blocks", () => {
  const first = mergeServerReport("operator narrative", "one");
  expect(mergeServerReport(first, "two")).toBe("operator narrative\n\n<!-- chief-of-staff-server:start -->\ntwo\n<!-- chief-of-staff-server:end -->");
  expect(() => mergeServerReport("<!-- chief-of-staff-server:start -->", "two")).toThrow();
  expect(dueServerSlot("2026-12-11T23:00:00+04:00", new Date("2026-12-11T22:59:59+04:00"))).toBeNull();
  expect(dueServerSlot("2026-12-11T23:00:00+04:00", new Date("2026-12-12T00:15:00+04:00"))).toBe("2026-12-11T20:00:00.000Z");
});
const support = await getEmbeddedPostgresTestSupport();
(support.supported ? describe : describe.skip)("server reporting on PostgreSQL", () => {
  let temp: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>, db: ReturnType<typeof createDb>;
  const companyId = randomUUID(), issueId = randomUUID();
  const start = "2026-12-11T23:00:00+04:00";
  beforeAll(async () => {
    temp = await startEmbeddedPostgresTestDatabase("chief-sync-"); db = createDb(temp.connectionString);
    await db.insert(companies).values({ id: companyId, name: "SOONOS test", issuePrefix: "SYNC" });
    await db.insert(issues).values({ id: issueId, companyId, title: "Chief of Staff", status: "blocked" });
    const docs = documentService(db);
    await docs.upsertIssueDocument({ issueId, key: "chief-of-staff-server-sync", format: "markdown", body: JSON.stringify({ version: 1, enabled: true, scheduleId: "existing-schedule", startsAt: start, intervalMinutes: 60, verificationHours: 24 }), baseRevisionId: null });
    await docs.upsertIssueDocument({ issueId, key: "ceo-report-2026-12-11", format: "markdown", body: "operator business results", baseRevisionId: null });
  }, 30_000);
  afterAll(async () => { await temp?.cleanup(); });
  it("writes once under concurrent workers, survives recreation and rolls over Dubai dates", async () => {
    const first = await Promise.all([chiefOfStaffSyncService(db).tick(new Date(start)), chiefOfStaffSyncService(db).tick(new Date(start))]);
    expect(first.flat()).toHaveLength(1);
    const docs = documentService(db);
    const report = await docs.getIssueDocumentByKey(issueId, "ceo-report-2026-12-11");
    expect(report?.latestRevisionNumber).toBe(2);
    expect(report?.body).toContain("operator business results");
    expect(report?.body).toContain("ce reçu n'est pas un run Codex");
    expect(await chiefOfStaffSyncService(db).tick(new Date("2026-12-11T23:30:00+04:00"))).toEqual([]);
    await chiefOfStaffSyncService(db).tick(new Date("2026-12-12T00:00:00+04:00"));
    const next = await docs.getIssueDocumentByKey(issueId, "ceo-report-2026-12-12");
    expect(next?.latestRevisionNumber).toBe(1);
    expect((await commandCenterService(db).snapshot(companyId)).missions[0].status).toBe("blocked");
    expect((await commandCenterService(db).snapshot(companyId)).reports).toHaveLength(2);
  });
  it("rolls back the report if checkpoint persistence fails, then retries the same slot", async () => {
    const docs = documentService(db);
    const state = await docs.getIssueDocumentByKey(issueId, "chief-of-staff-server-state");
    const before = await docs.getIssueDocumentByKey(issueId, "ceo-report-2026-12-12");
    await db.update(documents).set({ lockedAt: new Date() }).where(eq(documents.id, state!.id));
    await expect(chiefOfStaffSyncService(db).tick(new Date("2026-12-12T01:00:00+04:00"))).rejects.toThrow();
    expect((await docs.getIssueDocumentByKey(issueId, before!.key))?.latestRevisionId).toBe(before!.latestRevisionId);
    await db.update(documents).set({ lockedAt: null }).where(eq(documents.id, state!.id));
    expect(await chiefOfStaffSyncService(db).tick(new Date("2026-12-12T01:00:00+04:00"))).toHaveLength(1);
    expect((await docs.getIssueDocumentByKey(issueId, before!.key))?.latestRevisionNumber).toBe(2);
  });
  it("honors pause and rejects a second reporting owner", async () => {
    const docs = documentService(db), config = await docs.getIssueDocumentByKey(issueId, "chief-of-staff-server-sync");
    await docs.upsertIssueDocument({ issueId, key: config!.key, format: "markdown", body: JSON.stringify({ ...JSON.parse(config!.body), enabled: false }), baseRevisionId: config!.latestRevisionId });
    expect(await chiefOfStaffSyncService(db).tick(new Date("2026-12-12T01:00:00+04:00"))).toEqual([]);
    const second = randomUUID();
    await db.insert(issues).values({ id: second, companyId, title: "Duplicate owner" });
    await docs.upsertIssueDocument({ issueId: second, key: config!.key, format: "markdown", body: config!.body, baseRevisionId: null });
    await expect(chiefOfStaffSyncService(db).tick(new Date(start))).rejects.toThrow("Multiple server reporting owners");
  });
});
