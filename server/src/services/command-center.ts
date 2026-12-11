import { and, eq, gte, inArray, lte, or, sql } from "drizzle-orm";
import { agents, approvals, companies, costEvents, documents, financeEvents, heartbeatRuns, issueDocuments, issueExecutionDecisions, issueRelations, issues, issueWorkProducts, projects, routines, routineTriggers, type Db } from "@paperclipai/db";
import { chiefOfStaffMissionSchema, chiefOfStaffRegistrySchema, type CommandCenterSnapshot } from "@paperclipai/shared";
import { notFound } from "../errors.js";

const iso = (value: Date | null) => value?.toISOString() ?? null;
export function parseCommandDocument(body: string): unknown {
  return JSON.parse(body.trim().replace(/^```(?:json)?\s*\n/, "").replace(/\n```$/, ""));
}
export function commandCenterService(db: Db) {
  return { snapshot: async (companyId: string, now = new Date()): Promise<CommandCenterSnapshot> => {
    const company = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId));
    if (!company.length) throw notFound("Company not found");
    const observedAt = now.toISOString();
    const day = new Date(now.getTime() + 4 * 3600_000).toISOString().slice(0, 10);
    const dayStart = new Date(`${day}T00:00:00+04:00`);
    const [missionRows, agentRows, projectRows, runRows, docRows, products, relations, decisions, approvalRows, routineRows, triggerRows, finance, costRows] = await Promise.all([
      db.select().from(issues).where(and(eq(issues.companyId, companyId), sql`${issues.hiddenAt} is null`)),
      db.select({ id: agents.id, name: agents.name }).from(agents).where(eq(agents.companyId, companyId)),
      db.select({ id: projects.id, name: projects.name, status: projects.status }).from(projects).where(eq(projects.companyId, companyId)),
      db.select({ id: heartbeatRuns.id, agentId: heartbeatRuns.agentId, status: heartbeatRuns.status, startedAt: heartbeatRuns.startedAt, context: heartbeatRuns.contextSnapshot, error: heartbeatRuns.error, createdAt: heartbeatRuns.createdAt })
        .from(heartbeatRuns).where(and(eq(heartbeatRuns.companyId, companyId), or(inArray(heartbeatRuns.status, ["running", "queued", "scheduled_retry"]), gte(heartbeatRuns.createdAt, dayStart)))),
      db.select({ issueId: issueDocuments.issueId, key: issueDocuments.key, body: documents.latestBody, updatedAt: documents.updatedAt })
        .from(issueDocuments).innerJoin(issues, and(eq(issueDocuments.issueId, issues.id), eq(issues.companyId, companyId), sql`${issues.hiddenAt} is null`)).innerJoin(documents, and(eq(issueDocuments.documentId, documents.id), eq(documents.companyId, companyId)))
        .where(and(eq(issueDocuments.companyId, companyId), or(inArray(issueDocuments.key, ["chief-of-staff", "chief-of-staff-registry"]), sql`${issueDocuments.key} like 'ceo-report-%'`))),
      db.select({ product: issueWorkProducts, executorId: heartbeatRuns.agentId }).from(issueWorkProducts)
        .leftJoin(heartbeatRuns, and(eq(issueWorkProducts.createdByRunId, heartbeatRuns.id), eq(heartbeatRuns.companyId, companyId)))
        .where(eq(issueWorkProducts.companyId, companyId)),
      db.select().from(issueRelations).where(eq(issueRelations.companyId, companyId)),
      db.select().from(issueExecutionDecisions).where(eq(issueExecutionDecisions.companyId, companyId)),
      db.select({ id: approvals.id, type: approvals.type, status: approvals.status, decidedAt: approvals.decidedAt, decisionNote: approvals.decisionNote }).from(approvals).where(eq(approvals.companyId, companyId)),
      db.select({ id: routines.id, title: routines.title, status: routines.status }).from(routines).where(eq(routines.companyId, companyId)),
      db.select().from(routineTriggers).where(eq(routineTriggers.companyId, companyId)),
      db.select({ currency: financeEvents.currency, direction: financeEvents.direction, amount: sql<number>`sum(${financeEvents.amountCents})`, estimated: financeEvents.estimated, events: sql<number>`count(*)` })
        .from(financeEvents).where(and(eq(financeEvents.companyId, companyId), gte(financeEvents.occurredAt, dayStart), lte(financeEvents.occurredAt, now)))
        .groupBy(financeEvents.currency, financeEvents.direction, financeEvents.estimated),
      db.select({ runId: costEvents.heartbeatRunId }).from(costEvents).where(and(eq(costEvents.companyId, companyId), gte(costEvents.occurredAt, dayStart))),
    ]);
    const warnings: string[] = [];
    const names = new Map(agentRows.map(a => [a.id, a.name]));
    const missions = missionRows.map(issue => {
      const doc = docRows.find(d => d.issueId === issue.id && d.key === "chief-of-staff");
      let planning = null;
      if (doc) {
        try { planning = chiefOfStaffMissionSchema.parse(parseCommandDocument(doc.body)); }
        catch { warnings.push(`${issue.identifier ?? issue.id}: calendrier invalide, dates non interprétées.`); }
      }
      const issueProducts = products.filter(p => p.product.issueId === issue.id);
      const evidence = issueProducts.map(({ product: p }) => ({ id: p.id, title: p.title, url: p.url, status: p.status, reviewState: p.reviewState }));
      // This is an observation, not a replacement for native completion gates.
      const latestDecision = decisions.filter(d => d.issueId === issue.id && d.stageType === "review")
        .sort((a,b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      const hasReview = !!latestDecision && latestDecision.outcome === "approved" && issueProducts.length > 0
        && issueProducts.every(p => !!p.executorId && p.product.updatedAt <= latestDecision.createdAt
          && (!!latestDecision.actorUserId || (!!latestDecision.actorAgentId && latestDecision.actorAgentId !== p.executorId)));
      return {
        id: issue.id, identifier: issue.identifier, title: issue.title, status: issue.status, projectId: issue.projectId, parentId: issue.parentId,
        owner: issue.assigneeAgentId ? names.get(issue.assigneeAgentId) ?? issue.assigneeAgentId : issue.assigneeUserId,
        startedAt: iso(issue.startedAt), completedAt: iso(issue.completedAt), executionRunId: issue.executionRunId,
        blockedBy: relations.filter(r => r.relatedIssueId === issue.id && missionRows.some(i => i.id === r.issueId && !["done", "cancelled"].includes(i.status))).map(r => r.issueId),
        planning, planningUpdatedAt: doc ? iso(doc.updatedAt) : null, evidence,
        quality: evidence.length && hasReview ? "evidence_and_independent_review" as const : evidence.length ? "evidence_attached" as const : "unverified" as const,
      };
    });
    const automations: CommandCenterSnapshot["automations"] = triggerRows.flatMap(t => {
      const routine = routineRows.find(r => r.id === t.routineId);
      return routine ? [{ id: t.id, title: routine.title, source: "Paperclip", status: t.enabled && routine.status === "active" ? "active" : "paused", cadence: t.cronExpression ? `${t.cronExpression} (${t.timezone ?? "UTC"})` : t.kind, lastRunAt: iso(t.lastFiredAt), nextRunAt: iso(t.nextRunAt), lastResult: t.lastResult, observedAt, url: null }] : [];
    });
    const externalIds = new Set<string>();
    for (const doc of docRows.filter(d => d.key === "chief-of-staff-registry").sort((a,b) => b.updatedAt.getTime() - a.updatedAt.getTime())) {
      try {
        const registry = chiefOfStaffRegistrySchema.parse(parseCommandDocument(doc.body));
        if (Date.parse(registry.observedAt) > now.getTime() || now.getTime() - Date.parse(registry.observedAt) > 2 * 3600_000) warnings.push("Registre des schedules externes ancien ou horodatage invalide : vérifier la source.");
        for (const a of registry.automations) {
          const identity = `${a.source}:${a.id}`;
          if (!externalIds.has(identity)) { automations.push({ ...a, observedAt: registry.observedAt }); externalIds.add(identity); }
        }
      } catch { warnings.push(`Registre invalide sur ${doc.issueId}.`); }
    }
    if (!externalIds.size) warnings.push("Schedules Work/Codex non synchronisés : aucune cadence externe présumée.");
    const currencies = new Map<string, CommandCenterSnapshot["finance"][number]>();
    for (const f of finance) {
      const row = currencies.get(f.currency) ?? { currency: f.currency, debitCents: 0, creditCents: 0, estimatedCents: 0, events: 0 };
      if (f.direction === "debit") row.debitCents += Number(f.amount); else row.creditCents += Number(f.amount);
      if (f.estimated) row.estimatedCents += Number(f.amount);
      row.events += Number(f.events); currencies.set(f.currency, row);
    }
    const todayRuns = runRows.filter(r => r.createdAt >= dayStart);
    const paidRuns = new Set(costRows.map(r => r.runId));
    const reportByDay = new Map<string, CommandCenterSnapshot["reports"][number]>();
    for (const doc of docRows.filter(d => /^ceo-report-\d{4}-\d{2}-\d{2}$/.test(d.key)).sort((a,b) => b.updatedAt.getTime() - a.updatedAt.getTime())) {
      if (reportByDay.has(doc.key)) { warnings.push(`Rapport quotidien dupliqué : ${doc.key}. Dernière révision affichée ; réconcilier les missions sources.`); continue; }
      reportByDay.set(doc.key, { ...doc, updatedAt: doc.updatedAt.toISOString() });
    }
    return { companyId, observedAt, timezone: "Asia/Dubai", missions, projects: projectRows,
      runs: runRows.map(r => ({ id: r.id, agentId: r.agentId, agentName: names.get(r.agentId) ?? r.agentId, status: r.status, startedAt: iso(r.startedAt), issueId: typeof r.context?.issueId === "string" ? r.context.issueId : missionRows.find(i => i.executionRunId === r.id || i.checkoutRunId === r.id)?.id ?? null, error: r.error })),
      automations, approvals: approvalRows.map(a => ({ ...a, decidedAt: iso(a.decidedAt) })), finance: [...currencies.values()],
      costCoverage: { runsToday: todayRuns.length, runsWithCostEvents: todayRuns.filter(r => paidRuns.has(r.id)).length },
      reports: [...reportByDay.values()].sort((a,b) => b.key.localeCompare(a.key)).slice(0, 31), warnings,
    };
  } };
}
