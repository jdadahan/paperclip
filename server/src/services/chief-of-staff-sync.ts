import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { documents, issueDocuments, issues, type Db } from "@paperclipai/db";
import { buildCeoDailyReport, dubaiDayKey } from "@paperclipai/shared";
import { z } from "zod";
import { commandCenterService, parseCommandDocument } from "./command-center.js";
import { documentService } from "./documents.js";
import { logActivity } from "./activity-log.js";
import { issueReferenceService } from "./issue-references.js";
import { documentAnnotationService } from "./document-annotations.js";

export const serverSyncConfigSchema = z.object({
  version: z.literal(1), enabled: z.boolean(),
  scheduleId: z.string().min(1),
  startsAt: z.string().datetime({ offset: true }),
  intervalMinutes: z.literal(60), verificationHours: z.literal(24),
}).strict();
const receiptSchema = z.object({ slot: z.string(), completedAt: z.string(), reportKey: z.string(), reportId: z.string(), revision: z.number(), sha256: z.string(), deploymentId: z.string().nullable() });
const stateSchema = z.object({ version: z.literal(1), scheduleId: z.string(), startedAt: z.string(), verificationEndsAt: z.string(), receipts: z.array(receiptSchema) });
const START = "<!-- chief-of-staff-server:start -->";
const END = "<!-- chief-of-staff-server:end -->";

/** Replace only our managed block; preserve operator and connector narrative verbatim. */
export function mergeServerReport(previous: string, projection: string) {
  const block = `${START}\n${projection}\n${END}`;
  const start = previous.indexOf(START), end = previous.indexOf(END);
  if ((start >= 0) !== (end >= 0) || (start >= 0 && (end < start || previous.indexOf(START, start + START.length) >= 0 || previous.indexOf(END, end + END.length) >= 0))) throw new Error("Ambiguous managed report block");
  return start < 0 ? `${previous}${previous ? "\n\n" : ""}${block}` : previous.slice(0, start) + block + previous.slice(end + END.length);
}

export function dueServerSlot(startsAt: string, now: Date) {
  const start = Date.parse(startsAt);
  return now.getTime() < start ? null : new Date(start + Math.floor((now.getTime() - start) / 3600_000) * 3600_000).toISOString();
}

/** Narrow reporting worker. Never starts agents, changes mission states or spends tokens. */
export function chiefOfStaffSyncService(db: Db) {
  return { tick: async (now = new Date()) => {
    const configurations = await db.select({ companyId: issueDocuments.companyId, issueId: issueDocuments.issueId, body: documents.latestBody })
      .from(issueDocuments).innerJoin(documents, and(eq(issueDocuments.documentId, documents.id), eq(issueDocuments.companyId, documents.companyId)))
      .innerJoin(issues, and(eq(issueDocuments.issueId, issues.id), eq(issueDocuments.companyId, issues.companyId), sql`${issues.hiddenAt} is null`))
      .where(eq(issueDocuments.key, "chief-of-staff-server-sync"));
    const results = [];
    for (const configuration of configurations) {
      if (configurations.filter(c => c.companyId === configuration.companyId).length !== 1) throw new Error("Multiple server reporting owners in company; refusing duplicate execution");
      const config = serverSyncConfigSchema.parse(parseCommandDocument(configuration.body));
      const slot = config.enabled ? dueServerSlot(config.startsAt, now) : null;
      if (!slot) continue;
      const changed = await db.transaction(async tx => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chief-of-staff-report:${configuration.companyId}`}, 0))`);
        const scoped = tx as unknown as Db;
        const docs = documentService(scoped);
        // Re-read under the lock so pause/config edits and competing replicas are respected.
        const currentConfig = await docs.getIssueDocumentByKey(configuration.issueId, "chief-of-staff-server-sync");
        if (!currentConfig || currentConfig.body !== configuration.body) return null;
        const checkpoint = await docs.getIssueDocumentByKey(configuration.issueId, "chief-of-staff-server-state");
        const previous = checkpoint ? stateSchema.parse(parseCommandDocument(checkpoint.body ?? "")) : null;
        if (previous && previous.scheduleId !== config.scheduleId) throw new Error("Schedule identity changed; explicit reconciliation required");
        if (previous?.receipts.some(r => r.slot >= slot)) return null;
        const snapshot = await commandCenterService(scoped).snapshot(configuration.companyId, now);
        const key = `ceo-report-${dubaiDayKey(now)}`;
        if (snapshot.reports.some(r => r.key === key && r.issueId !== configuration.issueId)) throw new Error("Daily report already exists on another mission");
        const existing = await docs.getIssueDocumentByKey(configuration.issueId, key);
        const startedAt = previous?.startedAt ?? now.toISOString();
        const verificationEndsAt = previous?.verificationEndsAt ?? new Date(now.getTime() + 24 * 3600_000).toISOString();
        const slots = new Set([...(previous?.receipts.map(r => r.slot) ?? []), slot]);
        const missing: string[] = [];
        for (let at = Date.parse(config.startsAt); at <= Math.min(now.getTime(), Date.parse(verificationEndsAt)); at += 3600_000) {
          const expected = new Date(at).toISOString();
          if (!slots.has(expected)) missing.push(expected);
        }
        const projection = buildCeoDailyReport(snapshot).replace("Brouillon généré depuis les données enregistrées ; livraison quotidienne et validation à confirmer.", "Projection native actualisée automatiquement côté serveur. Les résultats connecteurs non synchronisés restent inconnus.")
          + `\n\n## Reçu serveur\n\nSchedule existant : ${config.scheduleId}. Créneau : ${slot}. Exécuté : ${now.toISOString()}. Exécuteur : service Paperclip, sans navigateur local ; ce reçu n'est pas un run Codex ni une preuve de collecte externe.\n\nObservation 24 h : ${startedAt} → ${verificationEndsAt}. ${now.getTime() >= Date.parse(verificationEndsAt) ? "Fenêtre écoulée : vérifier les reçus et les interruptions avant de conclure." : "En cours, non encore validée."} ${slots.size} créneaux reçus ; créneaux manquants : ${missing.join(", ") || "aucun observé"}. Un relevé horaire ne prouve pas une disponibilité sans interruption entre deux relevés.\n\nLes contrôles d'isolation, coûts, reprise et arrêt des agents restent applicables. Aucune permission, mission ou automation n'est créée par cette synchronisation.`;
        const saved = await docs.upsertIssueDocument({ issueId: configuration.issueId, key, title: `Rapport CEO — ${dubaiDayKey(now)}`, format: "markdown", body: mergeServerReport(existing?.body ?? "", projection), baseRevisionId: existing?.latestRevisionId ?? null, lockedDocumentStrategy: "conflict", changeSummary: `Server report synchronization; existing schedule ${config.scheduleId}; slot ${slot}` });
        const receipt = { slot, completedAt: now.toISOString(), reportKey: key, reportId: saved.document.id, revision: saved.document.latestRevisionNumber, sha256: createHash("sha256").update(saved.document.body).digest("hex"), deploymentId: process.env.RAILWAY_DEPLOYMENT_ID ?? null };
        const allReceipts = [...(previous?.receipts ?? []), receipt];
        // Retain the initial observation evidence permanently, plus recent operation.
        const receipts = allReceipts.length > 50 ? [...allReceipts.slice(0, 26), ...allReceipts.slice(-24)] : allReceipts;
        const state = { version: 1, scheduleId: config.scheduleId, startedAt, verificationEndsAt, receipts };
        const stateSaved = await docs.upsertIssueDocument({ issueId: configuration.issueId, key: "chief-of-staff-server-state", title: "Reçus de synchronisation serveur", format: "markdown", body: `\`\`\`json\n${JSON.stringify(state, null, 2)}\n\`\`\``, baseRevisionId: checkpoint?.latestRevisionId ?? null, lockedDocumentStrategy: "conflict", changeSummary: `Atomic report receipt ${slot}` });
        await logActivity(scoped, { companyId: configuration.companyId, actorType: "system", actorId: "chief-of-staff-server-sync", action: saved.created ? "issue.document_created" : "issue.document_updated", entityType: "issue", entityId: configuration.issueId, details: { ...receipt, scheduleId: config.scheduleId, reportOnly: true, stateDocumentId: stateSaved.document.id } });
        return { issueId: configuration.issueId, document: saved.document, stateDocumentId: stateSaved.document.id, receipt };
      });
      if (changed) {
        const refs = issueReferenceService(db);
        await refs.syncDocument(changed.document.id);
        await refs.syncDocument(changed.stateDocumentId);
        await documentAnnotationService(db).remapOpenThreadsForDocument({ issueId: changed.issueId, key: changed.receipt.reportKey, documentId: changed.document.id, nextRevisionId: changed.document.latestRevisionId!, nextRevisionNumber: changed.document.latestRevisionNumber, nextBody: changed.document.body });
        results.push(changed.receipt);
      }
    }
    return results;
  } };
}
