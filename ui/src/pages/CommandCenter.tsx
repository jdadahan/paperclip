import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { buildCeoDailyReport, isInAgendaWindow, agendaMissions, dubaiDayKey, type CommandCenterMission, type CommandCenterSnapshot } from "@paperclipai/shared";
import { api } from "../api/client";
import { useCompany } from "../context/CompanyContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { Link } from "@/lib/router";
import { ChiefOfStaffPlanEditor } from "../components/ChiefOfStaffPlanEditor";
import { MarkdownBody } from "../components/MarkdownBody";

const tabs = ["Aujourd’hui", "7 jours", "Mois", "Missions", "Dossiers", "Blocages", "CEO", "Exécution", "Automations", "Résultats", "Finance", "Décisions", "Rapport CEO"] as const;
type Tab = typeof tabs[number];
const date = (v: string | null) => v ? new Intl.DateTimeFormat("fr-FR", { timeZone: "Asia/Dubai", dateStyle: "short", timeStyle: "short" }).format(new Date(v)) : "Non renseigné";
const safeUrl = (v: string | null) => v && /^https?:\/\//.test(v) ? v : undefined;
const quality = { evidence_and_independent_review: "Preuves + revue indépendante enregistrée", evidence_attached: "Preuves jointes · validation à vérifier", unverified: "Preuves / validation manquantes" };

export function CeoReportBody({ body }: { body: string }) {
  const start = "<!-- chief-of-staff-server:start -->", end = "<!-- chief-of-staff-server:end -->";
  const first = body.indexOf(start), last = body.indexOf(end);
  if (first < 0 || last < first || body.indexOf(start, first + start.length) >= 0 || body.indexOf(end, last + end.length) >= 0) return <MarkdownBody>{body}</MarkdownBody>;
  const current = body.slice(first + start.length, last).trim();
  const history = (body.slice(0, first) + body.slice(last + end.length)).trim();
  return <><MarkdownBody>{current}</MarkdownBody>{history && <details className="my-4 border rounded p-3"><summary className="cursor-pointer text-sm text-muted-foreground">Historique conservé · version précédente</summary><MarkdownBody>{history}</MarkdownBody></details>}</>;
}

function MissionList({ rows }: { rows: CommandCenterMission[] }) {
  if (!rows.length) return <p className="text-muted-foreground py-5">Aucune mission dans cette vue.</p>;
  return <div className="divide-y">{rows.map(m => <article key={m.id} className="py-4 space-y-2">
    <div className="flex flex-wrap justify-between gap-2"><Link className="font-medium hover:underline" to={`/issues/${m.identifier ?? m.id}`}>{m.identifier} · {m.title}</Link><span className="text-xs border rounded-full px-3 py-1">{m.status}</span></div>
    <p className="text-sm text-muted-foreground">{m.owner ?? "Responsable manquant"} · Début prévu : {date(m.planning?.plannedStartAt ?? null)} · Échéance : {date(m.planning?.dueAt ?? null)}</p>
    {m.planning?.objective && <p className="text-sm">Objectif : {m.planning.objective}</p>}
    {m.planning?.nextAction && <p className="text-sm">Prochaine action : {m.planning.nextAction}</p>}
    {m.planning?.blocker && <p className="text-sm text-amber-600">Blocage : {m.planning.blocker}</p>}
    {!!m.blockedBy.length && <p className="text-sm">Dépendances : {m.blockedBy.map(id => <Link key={id} className="underline mr-2" to={`/issues/${id}`}>{id.slice(0,8)}</Link>)}</p>}
    {m.planning?.ceoAction && <p className="text-sm font-medium">Décision CEO : {m.planning.ceoAction}</p>}
    <p className="text-xs text-muted-foreground">{quality[m.quality]} · Plan actualisé : {date(m.planningUpdatedAt)}</p>
    <ChiefOfStaffPlanEditor issueId={m.id} />
    {m.evidence.map(p => <div className="text-sm" key={p.id}>{safeUrl(p.url) ? <a className="underline" href={safeUrl(p.url)} target="_blank" rel="noreferrer">{p.title}</a> : p.title} · {p.status} · revue {p.reviewState}</div>)}
  </article>)}</div>;
}

export function CommandCenter() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  const [tab, setTab] = useState<Tab>("Aujourd’hui");
  const [reportDraft, setReportDraft] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const query = useQuery({ queryKey: ["command-center", selectedCompanyId], enabled: !!selectedCompanyId,
    queryFn: () => api.get<CommandCenterSnapshot>(`/companies/${selectedCompanyId}/command-center`), refetchInterval: 30_000 });
  useEffect(() => { setBreadcrumbs([{ label: "Command Center" }]); }, [setBreadcrumbs]);
  if (!selectedCompanyId) return <p>Sélectionnez une entreprise.</p>;
  if (query.isPending) return <p role="status">Chargement du Command Center…</p>;
  if (query.isError) return <div role="alert">Données indisponibles : {query.error.message}. <button className="underline" onClick={() => query.refetch()}>Réessayer</button></div>;
  const d = query.data;
  const running = d.runs.filter(r => r.status === "running");
  const blocked = d.missions.filter(m => m.status === "blocked" || m.blockedBy.length > 0 || m.planning?.blocker);
  const ceo = d.missions.filter(m => m.planning?.ceoAction);
  const pending = d.approvals.filter(a => a.status === "pending" || a.status === "revision_requested");
  let missions = d.missions;
  if (tab === "Aujourd’hui" || tab === "7 jours" || tab === "Mois") missions = agendaMissions(missions, d.observedAt, tab === "Aujourd’hui" ? "daily" : tab === "7 jours" ? "weekly" : "monthly");
  if (tab === "Blocages") missions = blocked;
  if (tab === "CEO") missions = ceo;
  const filtered = missions.filter(m => (status === "all" || m.status === status) && `${m.identifier} ${m.title} ${m.owner ?? ""}`.toLowerCase().includes(search.toLowerCase()));
  const calendarScope = tab === "Aujourd’hui" ? "daily" : tab === "7 jours" ? "weekly" : tab === "Mois" ? "monthly" : null;
  const occurrences = calendarScope ? d.automations.filter(a => a.status === "active" && a.nextRunAt && isInAgendaWindow(a.nextRunAt, d.observedAt, calendarScope)) : [];
  const missionTab = ["Aujourd’hui", "7 jours", "Mois", "Missions", "Blocages", "CEO"].includes(tab);
  return <div className="max-w-7xl mx-auto space-y-6 pb-10">
    <header className="flex flex-wrap justify-between gap-3"><div><p className="text-xs uppercase tracking-widest text-muted-foreground">Chief of Staff · CEO Overview</p><h1 className="text-3xl font-semibold">Command Center</h1><p className="text-sm text-muted-foreground">Asia/Dubai · Données relevées le {date(d.observedAt)}</p></div><button className="border rounded-md px-4 py-2 self-center" onClick={() => query.refetch()} disabled={query.isFetching}>{query.isFetching ? "Actualisation…" : "Actualiser"}</button></header>
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">{[["Exécutions actives", running.length], ["Missions bloquées", blocked.length], ["Actions / validations CEO", ceo.length + pending.length], ["Missions sans calendrier", d.missions.filter(m => !m.planning?.dueAt && !m.planning?.plannedStartAt).length]].map(([label,value]) => <div key={label} className="border rounded-xl p-4"><p className="text-xs text-muted-foreground">{label}</p><p className="text-3xl font-semibold mt-2">{value}</p></div>)}</div>
    {!!d.warnings.length && <div role="status" className="border border-amber-500/40 bg-amber-500/5 rounded-lg p-3 text-sm space-y-1">{d.warnings.map((w,i) => <p key={i}>{w}</p>)}</div>}
    <nav aria-label="Rubriques du Command Center" className="flex flex-wrap gap-2">{tabs.map(t => <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)} className={`px-3 py-2 rounded-lg text-sm border ${tab === t ? "bg-foreground text-background" : "hover:bg-muted"}`}>{t}</button>)}</nav>
    <section className="border rounded-xl p-5"><h2 className="text-xl font-medium mb-4">{tab}</h2>
      {missionTab && <><div className="flex flex-wrap gap-3"><input aria-label="Rechercher une mission ou un responsable" className="border rounded-md p-2 bg-background" placeholder="Mission, responsable…" value={search} onChange={e => setSearch(e.target.value)} /><select aria-label="État" className="border rounded-md p-2 bg-background" value={status} onChange={e => setStatus(e.target.value)}>{["all","backlog","todo","in_progress","in_review","blocked","done","cancelled"].map(s => <option key={s} value={s}>{s === "all" ? "Tous les états" : s}</option>)}</select></div><MissionList rows={filtered} />{tab === "CEO" && pending.map(a => <p key={a.id} className="py-2"><Link className="underline" to={`/approvals/${a.id}`}>{a.type} · {a.status} · Ouvrir la demande</Link></p>)}</>}
      {calendarScope && <div className="mt-5 border-t pt-4"><h3 className="font-medium">Prochaines occurrences récurrentes connues</h3><p className="text-xs text-muted-foreground mb-3">Prochaine date fournie par le schedule existant. Les passages suivants restent gérés par sa cadence ; aucune exécution supplémentaire n’est créée.</p>{occurrences.map(a => <p className="text-sm py-2" key={`${a.source}:${a.id}`}>{a.title} · {date(a.nextRunAt)} · {a.cadence} · source relevée {date(a.observedAt)}</p>)}{!occurrences.length && <p className="text-sm text-muted-foreground">Aucune occurrence connue dans cette période.</p>}</div>}
      {tab === "Dossiers" && <div className="space-y-5">{d.projects.map(p => <div key={p.id}><Link className="font-medium underline" to={`/projects/${p.id}`}>{p.name} · {p.status}</Link><MissionList rows={d.missions.filter(m => m.projectId === p.id)} /></div>)}<h3 className="font-medium">Sans dossier</h3><MissionList rows={d.missions.filter(m => !m.projectId)} /></div>}
      {tab === "Exécution" && <><p className="text-sm text-muted-foreground mb-4">Concurrence observée : {running.length} runs actifs. Un état « in_progress » seul ne prouve pas une exécution. Runs du jour et files actives.</p><div className="space-y-3">{d.runs.map(r => <div key={r.id} className="border rounded-lg p-3"><Link className="font-medium underline" to={`/agents/${r.agentId}/runs/${r.id}`}>{r.agentName} · {r.status}</Link><p className="text-xs">Début : {date(r.startedAt)} · {r.issueId ? <Link className="underline" to={`/issues/${r.issueId}`}>Mission</Link> : "Mission non rattachée"}</p>{r.error && <p className="text-sm text-amber-600">{r.error}</p>}</div>)}{!d.runs.length && <p>Aucun run observé.</p>}</div><Link className="underline block mt-4" to="/dashboard/live">Ouvrir le moniteur natif</Link></>}
      {tab === "Automations" && <><p className="text-sm text-muted-foreground mb-4">Schedules existants uniquement. Les observations externes portent leur date de collecte ; une exécution planifiée ne prouve pas un résultat.</p>{d.automations.map(a => <article key={`${a.source}:${a.id}`} className="py-3 border-b"><p className="font-medium">{a.title} · {a.status}</p><p className="text-sm">{a.source} · {a.cadence}</p><p className="text-xs">Dernier passage : {date(a.lastRunAt)} · Prochain : {date(a.nextRunAt)} · Relevé : {date(a.observedAt)}</p><p className="text-sm">{a.lastResult ?? "Résultat non vérifié"}</p>{safeUrl(a.url) && <a className="underline text-xs" href={safeUrl(a.url)} target="_blank" rel="noreferrer">Source</a>}</article>)}{!d.automations.length && <p>Aucun schedule synchronisé.</p>}</>}
      {tab === "Résultats" && <><p className="text-sm text-muted-foreground mb-4">Mesures déclarées avec source et date, à rapprocher du livrable et de sa revue.</p>{d.missions.map(m => (m.planning?.results ?? []).map((r,i) => <article className="py-3 border-b" key={`${m.id}:${i}`}><Link className="underline" to={`/issues/${m.identifier ?? m.id}`}>{m.title}</Link><p>{r.metric} : <strong>{r.value} {r.unit}</strong> · {date(r.measuredAt)}</p><a className="underline text-sm" href={r.evidence.url} target="_blank" rel="noreferrer">{r.evidence.label}</a></article>))}{!d.missions.some(m => m.planning?.results.length) && <p>Aucun résultat mesuré renseigné.</p>}</>}
      {tab === "Finance" && <><p className="text-sm text-muted-foreground mb-4">Journal financier du {dubaiDayKey(d.observedAt)} (Dubai). Crédits comptables et chiffre d’affaires sont distincts. Couverture coûts IA : {d.costCoverage.runsWithCostEvents}/{d.costCoverage.runsToday} runs du jour avec événement de coût ; les coûts absents restent inconnus.</p>{d.finance.map(f => <p className="py-2" key={f.currency}>{f.currency} · Débits {(f.debitCents/100).toFixed(2)} · Crédits {(f.creditCents/100).toFixed(2)} · Montants estimés {(f.estimatedCents/100).toFixed(2)} · {f.events} événements</p>)}{!d.finance.length && <p>Aucun événement financier enregistré aujourd’hui. Dépenses et revenus non établis.</p>}<Link className="underline block mt-3" to="/costs">Ouvrir les coûts et budgets natifs</Link></>}
      {tab === "Décisions" && <>{d.approvals.filter(a => a.decidedAt).map(a => <article className="py-3 border-b" key={a.id}><Link className="underline" to={`/approvals/${a.id}`}>{a.type} · {a.status}</Link><p className="text-xs">{date(a.decidedAt)}</p><p className="text-sm">{a.decisionNote}</p></article>)}{!d.approvals.some(a => a.decidedAt) && <p>Aucune décision d’approbation enregistrée.</p>}</>}
      {tab === "Rapport CEO" && <><button className="border rounded px-3 py-2 mb-4" onClick={() => setReportDraft(buildCeoDailyReport(d))}>Préparer un brouillon depuis les données actuelles</button>{reportDraft && <details open className="mb-5"><summary>Brouillon local · non enregistré / non envoyé</summary><MarkdownBody>{reportDraft}</MarkdownBody></details>}{!d.reports.length && <p>Aucun rapport quotidien enregistré dans la mission Chief of Staff. Le schedule existant reste responsable du rapport.</p>}{d.reports.map(r => <details key={`${r.issueId}:${r.key}`} open={r === d.reports[0]} className="mb-4"><summary className="cursor-pointer">{r.key} · {date(r.updatedAt)}</summary><CeoReportBody body={r.body} /><Link className="underline text-xs" to={`/issues/${r.issueId}`}>Mission source</Link></details>)}</>}
    </section>
  </div>;
}
