import { z } from "zod";

const timestamp = z.string().datetime({ offset: true });
const evidence = z.object({ label: z.string().min(1), url: z.string().url().refine(v => /^https?:\/\//.test(v)) });
/** Stored in the existing issue document, key chief-of-staff. Never creates an issue. */
export const chiefOfStaffMissionSchema = z.object({
  version: z.literal(1),
  plannedStartAt: timestamp.nullable().default(null),
  dueAt: timestamp.nullable().default(null),
  objective: z.string().default(""),
  nextAction: z.string().default(""),
  blocker: z.string().nullable().default(null),
  ceoAction: z.string().nullable().default(null),
  results: z.array(z.object({ metric: z.string(), value: z.number(), unit: z.string(), measuredAt: timestamp, evidence })).default([]),
}).strict().refine(v => !v.plannedStartAt || !v.dueAt || Date.parse(v.plannedStartAt) <= Date.parse(v.dueAt), "Deadline must follow planned start");
export type ChiefOfStaffMission = z.infer<typeof chiefOfStaffMissionSchema>;

/** External schedules are observations of existing schedules, never executable copies. */
export const chiefOfStaffRegistrySchema = z.object({
  version: z.literal(1),
  observedAt: timestamp,
  automations: z.array(z.object({
    id: z.string().min(1), title: z.string(), source: z.string(), url: z.string().url().refine(v => /^https?:\/\//.test(v)),
    status: z.enum(["active", "paused", "finished", "unknown"]), cadence: z.string(),
    lastRunAt: timestamp.nullable(), nextRunAt: timestamp.nullable(),
    lastResult: z.string().nullable(),
  })).default([]),
}).strict();
export type ChiefOfStaffRegistry = z.infer<typeof chiefOfStaffRegistrySchema>;

export interface CommandCenterMission {
  id: string; identifier: string | null; title: string; status: string;
  projectId: string | null; parentId: string | null; owner: string | null;
  startedAt: string | null; completedAt: string | null;
  blockedBy: string[]; executionRunId: string | null;
  planning: ChiefOfStaffMission | null; planningUpdatedAt: string | null;
  evidence: Array<{ id: string; title: string; url: string | null; status: string; reviewState: string }>;
  quality: "evidence_and_independent_review" | "evidence_attached" | "unverified";
}
export interface CommandCenterSnapshot {
  companyId: string; observedAt: string; timezone: "Asia/Dubai";
  missions: CommandCenterMission[];
  projects: Array<{ id: string; name: string; status: string }>;
  runs: Array<{ id: string; agentId: string; agentName: string; status: string; startedAt: string | null; issueId: string | null; error: string | null }>;
  automations: Array<{ id: string; title: string; source: string; status: string; cadence: string; lastRunAt: string | null; nextRunAt: string | null; lastResult: string | null; observedAt: string; url: string | null }>;
  approvals: Array<{ id: string; type: string; status: string; decidedAt: string | null; decisionNote: string | null }>;
  finance: Array<{ currency: string; debitCents: number; creditCents: number; estimatedCents: number; events: number }>;
  costCoverage: { runsToday: number; runsWithCostEvents: number };
  reports: Array<{ issueId: string; key: string; body: string; updatedAt: string }>;
  warnings: string[];
}

export function dubaiDayKey(value: string | Date): string {
  const date = new Date(value);
  return new Date(date.getTime() + 4 * 3600_000).toISOString().slice(0, 10);
}
export function isInAgendaWindow(value: string, now: string, scope: "daily" | "weekly" | "monthly"): boolean {
  const day = dubaiDayKey(now);
  const end = scope === "monthly" ? `${day.slice(0, 7)}-32`
    : dubaiDayKey(new Date(Date.parse(`${day}T00:00:00+04:00`) + (scope === "weekly" ? 7 : 1) * 86400_000));
  const key = dubaiDayKey(value);
  return key >= (scope === "monthly" ? `${day.slice(0, 7)}-01` : day) && key < end;
}
export function agendaMissions(missions: CommandCenterMission[], now: string, scope: "daily" | "weekly" | "monthly") {
  return missions.filter(m => [m.planning?.plannedStartAt, m.planning?.dueAt].some(v => !!v && isInAgendaWindow(v, now, scope)))
    .sort((a, b) => (a.planning?.dueAt ?? a.planning?.plannedStartAt ?? "").localeCompare(b.planning?.dueAt ?? b.planning?.plannedStartAt ?? ""));
}

/** Read-only report projection. Persistence/delivery belongs to the existing Chief of Staff schedule. */
export function buildCeoDailyReport(snapshot: CommandCenterSnapshot): string {
  const d = snapshot;
  const day = dubaiDayKey(d.observedAt);
  const list = (rows: CommandCenterMission[]) => rows.length ? rows.map(m => `- ${m.identifier ?? m.id} — ${m.title} (${m.status}), ${m.owner ?? "responsable non renseigné"}. Échéance : ${m.planning?.dueAt ?? "non renseignée"}. Prochaine action : ${m.planning?.nextAction || "non renseignée"}.`).join("\n") : "Aucune mission enregistrée dans cette rubrique.";
  const tomorrow = new Date(Date.parse(`${day}T00:00:00+04:00`) + 86400_000).toISOString();
  const completed = d.missions.filter(m => m.completedAt && dubaiDayKey(m.completedAt) === day);
  const overdue = d.missions.filter(m => !["done", "cancelled"].includes(m.status) && m.planning?.dueAt && Date.parse(m.planning.dueAt) < Date.parse(d.observedAt));
  return [
    `# Rapport CEO — ${day} · Asia/Dubai`,
    `Données observées : ${d.observedAt}. Brouillon généré depuis les données enregistrées ; livraison quotidienne et validation à confirmer.`,
    "## Livraisons du jour et preuves", list(completed),
    ...completed.map(m => `${m.identifier ?? m.id} : ${m.quality === "evidence_and_independent_review" ? "preuves et revue indépendante enregistrées" : "validation non établie"}. ${m.evidence.map(e => e.url ? `[${e.title}](${e.url})` : e.title).join(" · ") || "Aucune preuve jointe"}.`),
    "## Résultats mesurés", d.missions.flatMap(m => (m.planning?.results ?? []).map(r => `- ${m.identifier ?? m.id} : ${r.metric} = ${r.value} ${r.unit}, mesuré ${r.measuredAt}, source ${r.evidence.url}.`)).join("\n") || "Aucun résultat mesuré renseigné.",
    "## Agenda demain", list(agendaMissions(d.missions, tomorrow, "daily")),
    "## Prochains 7 jours", list(agendaMissions(d.missions, d.observedAt, "weekly")),
    "## Échéances du mois", list(agendaMissions(d.missions, d.observedAt, "monthly")),
    "## Retards", list(overdue),
    "## Blocages et solutions", ...d.missions.filter(m => m.status === "blocked" || m.blockedBy.length || m.planning?.blocker).map(m => `- ${m.identifier ?? m.id} : ${m.planning?.blocker ?? "cause à préciser"}. Dépendances : ${m.blockedBy.join(", ") || "non renseignées"}. Prochaine action : ${m.planning?.nextAction || "non renseignée"}.`),
    "## Interventions CEO", ...d.missions.filter(m => m.planning?.ceoAction).map(m => `- ${m.identifier ?? m.id} : ${m.planning!.ceoAction}`), ...d.approvals.filter(a => ["pending", "revision_requested"].includes(a.status)).map(a => `- Approbation ${a.id} : ${a.type}, ${a.status}.`),
    "## Exécution parallèle", `${d.runs.filter(r => r.status === "running").length} runs actifs observés ; ${d.runs.filter(r => r.status === "queued").length} en file. Un run réussi ne certifie pas la livraison métier.`,
    "## Automations", ...d.automations.map(a => `- ${a.title} (${a.source}, ${a.id}) : ${a.status}, ${a.cadence}. Dernier passage ${a.lastRunAt ?? "inconnu"}, prochain ${a.nextRunAt ?? "inconnu"}. Résultat ${a.lastResult ?? "non vérifié"}. Relevé ${a.observedAt}.`),
    "Une cadence manquée doit être rapprochée de ses reçus métier ; le schedule seul ne prouve pas l'action.",
    "## Finance du jour", ...d.finance.map(f => `- ${f.currency} : débits ${(f.debitCents/100).toFixed(2)}, crédits ${(f.creditCents/100).toFixed(2)}, estimations ${(f.estimatedCents/100).toFixed(2)}, ${f.events} événements.`),
    `Couverture coûts IA : ${d.costCoverage.runsWithCostEvents}/${d.costCoverage.runsToday} runs du jour avec événement de coût. Coût absent = inconnu. Crédits comptables ≠ revenus certifiés. Ne pas additionner des devises ou un coût avec son miroir financier.`,
    "## Données manquantes et limites", ...d.warnings.map(w => `- ${w}`),
    `${d.missions.filter(m => !m.planning?.dueAt && !m.planning?.plannedStartAt).length} missions sans calendrier. Aucune action ou publication absente des reçus n'est présumée réalisée.`,
  ].join("\n\n");
}
