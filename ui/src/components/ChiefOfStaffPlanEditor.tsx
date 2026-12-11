import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { chiefOfStaffMissionSchema, type ChiefOfStaffMission } from "@paperclipai/shared";
import { issuesApi } from "../api/issues";
import { ApiError } from "../api/client";

const local = (v: string | null) => v ? new Date(Date.parse(v) + 4 * 3600_000).toISOString().slice(0,16) : "";
const timestamp = (v: string) => v ? `${v}:00+04:00` : null;
export function ChiefOfStaffPlanEditor({ issueId }: { issueId: string }) {
  const cache = useQueryClient();
  const [plan, setPlan] = useState<ChiefOfStaffMission | null>(null);
  const [revision, setRevision] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function open() {
    setBusy(true); setError("");
    try {
      const doc = await issuesApi.getDocument(issueId, "chief-of-staff").catch(e => {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      });
      setPlan(chiefOfStaffMissionSchema.parse(doc ? JSON.parse(doc.body.trim().replace(/^```(?:json)?\s*\n/, "").replace(/\n```$/, "")) : { version: 1 }));
      setRevision(doc?.latestRevisionId ?? null);
    } catch (e) { setError(e instanceof Error ? e.message : "Lecture impossible"); }
    finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setError("");
    try {
      const parsed = chiefOfStaffMissionSchema.parse(plan);
      await issuesApi.upsertDocument(issueId, "chief-of-staff", { title: "Chief of Staff — calendrier et suivi", format: "markdown", body: JSON.stringify(parsed, null, 2), baseRevisionId: revision, changeSummary: "Mise à jour du calendrier depuis le Command Center" });
      await cache.invalidateQueries({ queryKey: ["command-center"] });
      setPlan(null);
    } catch (e) { setError(e instanceof ApiError && e.status === 409 ? "Le plan a changé. Fermez puis rouvrez pour charger la dernière version." : e instanceof Error ? e.message : "Enregistrement impossible"); }
    finally { setBusy(false); }
  }
  return <div className="text-sm">
    {!plan && <button className="underline" disabled={busy} onClick={open}>{busy ? "Chargement…" : "Modifier le calendrier et le suivi"}</button>}
    {error && <p role="alert" className="text-amber-600">{error}</p>}
    {plan && <form className="border rounded-lg p-3 space-y-3 mt-3" onSubmit={e => { e.preventDefault(); void save(); }}>
      <p className="text-xs text-muted-foreground">Horaires Dubai. Les résultats mesurés existants sont conservés.</p>
      <div className="flex flex-wrap gap-3">{(["plannedStartAt", "dueAt"] as const).map(key => <label key={key} className="flex flex-col gap-1">{key === "dueAt" ? "Échéance" : "Début prévu"}<input className="border rounded p-2 bg-background" type="datetime-local" value={local(plan[key])} onChange={e => setPlan({ ...plan, [key]: timestamp(e.target.value) })} /></label>)}</div>
      {(["objective", "nextAction", "blocker", "ceoAction"] as const).map(key => <label key={key} className="block">{{ objective: "Objectif mesurable", nextAction: "Prochaine action", blocker: "Blocage / cause / solution proposée", ceoAction: "Intervention CEO attendue" }[key]}<textarea className="block border rounded p-2 w-full bg-background" value={plan[key] ?? ""} onChange={e => setPlan({ ...plan, [key]: e.target.value || (key === "blocker" || key === "ceoAction" ? null : "") })} /></label>)}
      <button className="border rounded px-3 py-2 mr-2" disabled={busy} type="submit">{busy ? "Enregistrement…" : "Enregistrer"}</button><button type="button" className="underline" disabled={busy} onClick={() => { setPlan(null); setError(""); }}>Fermer</button>
    </form>}
  </div>;
}
