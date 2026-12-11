import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CommandCenterSnapshot } from "@paperclipai/shared";
const state = vi.hoisted(() => ({ query: {} as Record<string, unknown> }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => state.query }));
vi.mock("../context/CompanyContext", () => ({ useCompany: () => ({ selectedCompanyId: "company" }) }));
vi.mock("../context/BreadcrumbContext", () => ({ useBreadcrumbs: () => ({ setBreadcrumbs: () => {} }) }));
vi.mock("@/lib/router", () => ({ Link: ({ children }: { children: unknown }) => <span>{children as never}</span> }));
vi.mock("../components/MarkdownBody", () => ({ MarkdownBody: ({ children }: { children: string }) => <div>{children}</div> }));
vi.mock("../components/ChiefOfStaffPlanEditor", () => ({ ChiefOfStaffPlanEditor: () => null }));
import { CommandCenter, CeoReportBody } from "./CommandCenter";
const snapshot: CommandCenterSnapshot = { companyId: "company", observedAt: "2026-12-11T12:00:00Z", timezone: "Asia/Dubai", missions: [], projects: [], runs: [], automations: [], approvals: [], finance: [], costCoverage: { runsToday: 0, runsWithCostEvents: 0 }, reports: [], warnings: ["Schedules externes non synchronisés"] };
describe("Command Center display", () => {
  it("shows the current server report before collapsed history without exposing internal markers", () => {
    const html = renderToStaticMarkup(<CeoReportBody body={"old operator notes\n<!-- chief-of-staff-server:start -->\nfresh server data\n<!-- chief-of-staff-server:end -->"} />);
    expect(html.indexOf("fresh server data")).toBeLessThan(html.indexOf("old operator notes"));
    expect(html).toContain("Historique conservé");
    expect(html).not.toContain("<details open");
    expect(html).not.toContain("chief-of-staff-server");
  });
  beforeEach(() => { state.query = { isPending: false, isError: false, data: snapshot }; });
  it("labels source gaps and exposes all cockpit views without fake sample missions", () => {
    const html = renderToStaticMarkup(<CommandCenter />);
    expect(html).toContain("Schedules externes non synchronisés");
    for (const label of ["Rapport CEO", "Automations", "Décisions", "Finance", "7 jours", "Mois"]) expect(html).toContain(label);
    expect(html).toContain("Aucune mission dans cette vue");
  });
  it("shows read failures instead of presenting stale successes", () => {
    state.query = { isError: true, error: new Error("Unauthorized"), data: snapshot };
    const html = renderToStaticMarkup(<CommandCenter />);
    expect(html).toContain("Données indisponibles");
    expect(html).not.toContain("Exécutions actives");
  });
  it("never renders an empty company dashboard as loading success", () => {
    state.query = { isPending: true };
    expect(renderToStaticMarkup(<CommandCenter />)).toContain("Chargement du Command Center");
  });
});
