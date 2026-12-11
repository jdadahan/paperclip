import { describe, expect, it } from "vitest";
import { agendaMissions, buildCeoDailyReport, chiefOfStaffMissionSchema, chiefOfStaffRegistrySchema, dubaiDayKey, type CommandCenterMission } from "./command-center.js";
const mission = (id: string, start: string | null, due: string | null): CommandCenterMission => ({ id, identifier: id, title: id, status: "todo", projectId: null, parentId: null, owner: null, startedAt: null, completedAt: null, blockedBy: [], executionRunId: null, planning: chiefOfStaffMissionSchema.parse({ version: 1, plannedStartAt: start, dueAt: due }), planningUpdatedAt: null, evidence: [], quality: "unverified" });
describe("Chief of Staff planning", () => {
  it("uses Dubai midnight rather than UTC", () => expect(dubaiDayKey("2026-12-11T20:00:00Z")).toBe("2026-12-12"));
  it("rejects ambiguous dates and inverted deadlines", () => {
    expect(chiefOfStaffMissionSchema.safeParse({ version: 1, dueAt: "2026-12-12" }).success).toBe(false);
    expect(chiefOfStaffMissionSchema.safeParse({ version: 1, plannedStartAt: "2026-12-13T10:00:00+04:00", dueAt: "2026-12-12T10:00:00+04:00" }).success).toBe(false);
  });
  it("does not let planning replace native issue state", () => expect(chiefOfStaffMissionSchema.safeParse({ version: 1, status: "done" }).success).toBe(false));
  it("requires measured results with timestamp and evidence", () => expect(chiefOfStaffMissionSchema.safeParse({ version: 1, results: [{ metric: "Revenue", value: 12, unit: "USD" }] }).success).toBe(false));
  it("rejects unsafe evidence URLs", () => expect(chiefOfStaffMissionSchema.safeParse({ version: 1, results: [{ metric: "x", value: 1, unit: "x", measuredAt: "2026-12-11T10:00:00Z", evidence: { label: "x", url: "javascript:alert(1)" } }] }).success).toBe(false));
  it("includes a mission only once when both dates fall today", () => {
    const m = mission("one", "2026-12-11T10:00:00+04:00", "2026-12-11T12:00:00+04:00");
    expect(agendaMissions([m], "2026-12-11T08:00:00Z", "daily").map(m => m.id)).toEqual(["one"]);
  });
  it("excludes undated missions and next midnight from today", () => {
    expect(agendaMissions([mission("none", null, null), mission("next", null, "2026-12-12T00:00:00+04:00")], "2026-12-11T10:00:00Z", "daily")).toEqual([]);
  });
  it("uses a seven day half-open window across the year boundary", () => {
    const ms = [mission("in", null, "2027-01-01T00:00:00+04:00"), mission("out", null, "2027-01-04T00:00:00+04:00")];
    expect(agendaMissions(ms, "2026-12-28T10:00:00Z", "weekly").map(m => m.id)).toEqual(["in"]);
  });
  it("monthly roadmap covers the whole current month", () => {
    const ms = [mission("past", null, "2026-12-01T00:00:00+04:00"), mission("future", null, "2027-01-01T00:00:00+04:00")];
    expect(agendaMissions(ms, "2026-12-11T10:00:00Z", "monthly").map(m => m.id)).toEqual(["past"]);
  });
  it("requires timestamped observations for external schedules", () => expect(chiefOfStaffRegistrySchema.safeParse({ version: 1, automations: [] }).success).toBe(false));
});

it("daily report keeps missing spend unknown and does not certify a done mission", () => {
  const m = { ...mission("COS-1", null, null), status: "done", completedAt: "2026-12-11T10:00:00Z" };
  const report = buildCeoDailyReport({ companyId: "c", observedAt: "2026-12-11T11:00:00Z", timezone: "Asia/Dubai", missions: [m], projects: [], runs: [], automations: [], approvals: [], finance: [], costCoverage: { runsToday: 1, runsWithCostEvents: 0 }, reports: [], warnings: ["source absente"] });
  expect(report).toContain("validation non établie");
  expect(report).toContain("Coût absent = inconnu");
  expect(report).toContain("source absente");
  expect(report).toContain("0/1 runs");
});
