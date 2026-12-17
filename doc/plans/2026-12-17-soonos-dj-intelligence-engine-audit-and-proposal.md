# SOONOS DJ Intelligence Engine — Architecture Audit and Technical Proposal

**Status:** for approval. Stops after audit and proposal. No code, data, flag, schema or deployment was changed anywhere.
**Date:** 2026-12-17
**Evidence base:** `jdadahan/djmxr` at `5950a0d` (shallow clone, read-only), `jdadahan/soonos-dj-skills` at `e122f28`, djmxr issues #122/#123 (Skill Factory). Everything below comes from reading code and docs. I did not run djmxr tests or typecheck, and I had no access to the live database or production. See section 12.

Paths are in `jdadahan/djmxr` unless noted. This Paperclip repo contains no SOONOS product code, only the mission runner (`scripts/soonos-runner/`) and verification receipts.

---

## 0. Summary

### What the audit found

1. **There is no DJ knowledge store.** DJ craft knowledge exists in at least seven places with different shapes, no shared IDs and no versions: LLM prompts, TypeScript scoring rules, a trait catalog in the DJ Signature engine, hard-coded coaching clusters, scoring tables in the DB, the public skills Markdown, and MCP tool descriptions.
2. **Phrase evidence is not measured anywhere on mixes, but it is treated as if it were.** The published "Phrase Accuracy" subcategory resolves to the LLM's `phrase_alignment` score, falling back to `beat_alignment`. The per-transition `phrase_aligned` boolean is emitted by the LLM (`analyze-mix/index.ts:1478,1498`), then consumed downstream as measured evidence by the groove curve, DJ Signature, transition confidence labels and the Ask adapter. There is no downbeat, bar or phrase detector for mixes.
3. **The DSP layer is stronger than the knowledge layer.** Local tempo, beat phase (modulo one beat), transition candidates, energy dips, style shifts and loudness are measured, versioned in `dsp_config_versions`, and mostly kept in shadow mode with `scoring_impact: "none"`. The discipline needed (measure first, abstain, shadow before scoring) already exists in code and in `AGENTS.md`.
4. **Validation is the real blocker.** No annotated real-music corpus exists. Every accuracy figure in the repo is synthetic. Any phrase detector can only ship as shadow evidence with abstention until a corpus is authorized.
5. **Two things are called "brain".** "Music Brain" in code is an external catalogue/graph service (tracks, artists, BPM/key, discovery). It holds no DJ-technique knowledge. The "Musical Brain" in the public skills is the user's personal context (`userContext`, MCP tools). Neither should become the rule store.

### What I propose

- A **versioned DJ Knowledge Module** format stored as reviewed JSON files in git (no new table, service or registry), using the Skill Factory lifecycle and contract vocabulary. Rules declare required evidence with **provenance**, genre interpretation, artistic exceptions, confidence thresholds, scoring eligibility, coaching, exercises and regression fixtures.
- A pure **evaluator** with first-class `abstain`. A rule can only return `fail` on measured evidence; model-estimated evidence can only produce an `observation`.
- **Phrase Mixing Intelligence** as the first vertical slice, in two increments:
  - **1a — no new DSP.** Provenance-aware verdicts over today's evidence. Delivers value and proves the schema.
  - **1b — new DSP.** A bar-grid and phrase probe built from existing frame features, developed offline first, then shadow-only after a separate approval.
- Estimated **37–54 engineer-days** to a shadow-mode slice, **50–73** through coaching surfaces. Estimates are judgment-based, not measured (±40%).

### Decisions requested (details in section 11)

| # | Decision | Needed before |
|---|---|---|
| D1 | Approve git-versioned module files as the single knowledge store | B2 |
| D2 | Authorize an annotated corpus (60–100 transitions, ≥2 annotators, consent/rights checked) and annotator time | B5 |
| D3 | Confirm the reading of "Music Brain" and "Learning Sessions" (section 1) | B1 |
| D4 | Approve provenance-labelling of existing LLM evidence in user-facing wording (changes text, not scores) | B10 |
| D5 | Approve adding a shadow `phrase` stage to `dsp-finalize` (needs an RPC/migration; djmxr backend edits can auto-deploy) | B8 |
| D6 | Confirm in-house TypeScript only for this slice (no Essentia, madmom, Beat This!, ACRCloud, AudD, Demucs) | B6 |

---

## 1. Scope reading and assumptions

- **"Music Brain"** = `src/lib/musicBrain*` plus the external Music Brain service (catalogue/graph). Its rules in `AGENTS.md`: every call goes through `musicBrain/client.server.ts`; Brain feeds the catalogue but never overwrites SOONOS-measured values; a per-feature `app_config.music_brain_mode` flag defaults to `local`.
- **"Mix Analysis"** = `analyze-mix`, `run-analysis-job`, `dsp-chunk-worker`, `dsp-finalize`, `_shared/*`, and the `mix_reports` table.
- **"Learning Sessions"** is not a named module in the code. I mapped it to `src/lib/learning/*` (human DJ verdicts vs SOONOS verdicts, the learning flywheel) and the daily drill / `coach_actions` flow. **Please confirm.**
- **"My Sound Evolution"** = the `/dashboard/coach` page (eyebrow "SOUND EVOLUTION"), with MCP `get_progression`.
- **"DJ Skill Factory"** = issue #122, draft PR #123 (`feature/skill-factory-foundation`, docs and offline scripts only, runtime import blocked until #104 passes), plus the public `soonos-dj-skills` repo.
- Repo conventions that bind the design: `docs/deep-mix-intelligence/*-lab` directories are offline and must never be imported by runtime code; mix score rules change only after an approved corpus comparison (`AGENTS.md`, "Mix style shadow"); backend edits in djmxr can auto-deploy (`AGENTS.md`, incident-preparation note).

---

## 2. Phase 1 — Architecture audit (Deliverable 1)

### 2.1 Mix Analysis pipeline (simplified)

```
upload / URL import
  ├─ analyze-mix            LLM (pinned Gemini Flash), audio segments + client BPM/key hints
  │     → *_subscores (6 layers), transitions[].evidence, energy_data, summary, mood
  └─ DSP chain              dsp-chunk-worker (byte-range slices → FrameFeatures + loudness partials)
        → dsp-finalize (staged, compare-and-set on dsp_jobs.measurements.finalize.rev)
            scanning → core (grid, loudness) → publish → extras (energy → style → shadow)
        (older single-pass path: dspProdPass inside run-analysis-job)
                              ↓
  mix_reports: overall_score (= categories_v7r.final), v7_details,
               detailed_analysis { dsp_measurements, energy_dips_measured,
                 style_shifts_measured, dsp_v2_shadow, style_shadow_v1, transitions[], *_subscores },
               report_v2, coach_context, mix_story
                              ↓
  consumers: report UI/PDF · Ask + workspace assistant adapters · MCP tools
             · DJ Signature · reportCoaching clusters · Learning
```

Frame features: mono PCM, Butterworth low-pass at 9.9 kHz, decimated to 22.05 kHz, FFT 1024, **20 ms hop**; per frame a dB level, a half-wave-rectified spectral flux, and 8 log bands (edges 30/80/160/320/640/1280/2560/5120/11000 Hz) (`_shared/dspProdPass.ts`, `transitionDisruptions.ts`). Bands 0–1 (30–160 Hz) cover kick and bass fundamentals.

### 2.2 Audit by requested topic

| Topic | Finding | Where |
|---|---|---|
| **Music Brain architecture** | External catalogue/graph. Single client; per-feature mode switch; discovery outbox (SOONOS→Brain); hourly feed sync (Brain→SOONOS, gap-fills only NULL bpm/key/duration); search is Brain-first; Brain 2.0 pilot is isolated and never imported by live paths. Spend is capped by a ledger (`music_provider_costs`). Contains **no DJ-technique rules**. | `src/lib/musicBrain/*`, `musicBrainEngine/*`, `AGENTS.md` |
| **Mix Analysis / DSP** | See 2.1. LLM writes subscores and transitions; DSP measures loudness, grid phase, tempo, level steps, spectral discontinuity. Published score = `categories_v7r.final`; `executionEngineV7` supplies gating and the beatmatch ceiling. | `analyze-mix/index.ts`, `_shared/categoryEngineV7R.ts`, `executionEngineV7.ts` |
| **Beat detection** | No absolute beat timestamps on mixes. Per 1 s boundary, onset autocorrelation over 8 s windows gives a local period, **folded to beat level (0.3–0.75 s = 80–200 BPM)**, and a phase offset across the boundary **modulo one beat**, with peak and second-peak confidence. Client-only `analyzeLoop` returns up to 64 beats for loops. | `transitionDisruptions.ts` (`estimatePeriod`, `toBeat`, `phaseOffset`), `loopAnalysis/analyze.ts` |
| **Downbeat / bar / phrase** | **Absent for mixes.** Folding to one beat discards metrical level, so bar and phrase position cannot be recovered from stored outputs. Tracks only, in the browser: a 150 Hz low-pass flux picks the strongest of 4 beat phases as bar start (`banger/structure.ts`; `loopAnalysis/analyze.ts:218`), assuming constant tempo (±4 BPM global fit). | see left |
| **Section segmentation** | Mixes: none measured (LLM `section_awareness`, `energy_data`). Tracks: Structure V1 in the browser, bar-level features (loudness, 4 bands, onset density, stereo width, brightness), change points over 4/8-bar median windows, ≥2 feature groups, ≥0.6 confidence, 4-bar spacing, explicit `rejected[]` with reasons, "possible …" labels only. Evidence only, never scores. Needs ≥16 bars. | `src/lib/banger/structure.ts` |
| **Harmonic / key** | `keyDetect.ts` (Goertzel chroma + Krumhansl–Schmuckler + Camelot distance, with dual-key margin) is **not in the scoring pipeline**. Its only caller is `dsp-key-probe` (30 s windows, one per minute). `harmonic_clash` and `harmonic_compatibility` are LLM outputs. Catalogue key/BPM come from Music Brain gap-fill. | `_shared/keyDetect.ts`, `dsp-key-probe/index.ts` |
| **Energy** | Measured: per-frame dB, sustained energy dips (≥40 s, ≥3 dB under a 180 s half-width trend), style shifts (loss of rhythmic regularity, validated on 6 mixes). Energy dips pull the published score by up to 8 points on the single-pass path (`run-analysis-job:1771`); on the staged path extras run after publish (`dsp-finalize:299,366`), so I read them as reporting-only there. Needs confirming. LLM also emits `energy_data` points. | `energyDips.ts`, `styleShift.ts`, `categoryEngineV7R.ts` (`TRACTION`) |
| **Transition detection** | Production reports use **LLM-listed transitions** filtered by `reliableTransitions` and confidence tiers (≥75 high, 50–74 soft wording, <50 hidden). DSP shadow (`dspV2Shadow`): novelty-curve candidates (12–90 s zones, 6 s half-window, 5 s smoothing) and grid events (clean / drift / isolated break / phase jump). Offline V2 detector, synthetic holdout (10 fixtures, 7 GT): point F1 ±4 s 0.381→0.625, interval F1 0.571→0.875. No real corpus. | `transitionCandidates.ts`, `gridEventClassifier.ts`, `docs/deep-mix-intelligence/transition-v2` |
| **Scoring** | `categoryEngineV7R`: 5 categories × 6 subcategories (technique 0.25, storytelling 0.25, energy 0.20, surprise 0.15, identity 0.15), anchored LLM artistic base, weak-link and bounded tractions (coherence ≤12, energy ≤8, crowd ≤15), then DSP ceilings (beatmatch, level). A DSP value overrides the LLM on technical axes. Phrase Accuracy has weight 0.20 inside technique (0.05 of the weighted mean, before anchor and tractions). A legacy engine (`src/lib/scoring`, `v52Pipeline`: gates, a `phrase_mismatch` error flag when phrase_alignment ≤76) is still imported (`scoreBias.ts`); whether it affects live scores needs confirming. | `categoryEngineV7R.ts`, `src/lib/scoring/*` |
| **DJ knowledge / coaching prompts** | See 2.4. | |
| **DB schemas / API contracts** | See 2.5. | |
| **Skill Factory** | See 2.6. | |

### 2.3 The phrase evidence chain (the central finding)

```
LLM prompt "6. PHRASE ALIGNMENT — phrase_aligned: true if both tracks land on phrase boundary (8/16/32 bars)"
   analyze-mix/index.ts:1478,1498         → transitions[].evidence.phrase_aligned : boolean|null
   subscore  go_deeper_subscores.phrase_alignment  (subscoreSchema.ts; LLM, 0–100)
            │
            ├─ categoryEngineV7R.ts:145    phrasing ← phrase_alignment, else basic.beat_alignment   → PUBLISHED SCORE (Phrase Accuracy, source label "DSP_PLUS_AI")
            ├─ scoring/detectors.ts:187    "phrase_mismatch" error when ≤76 (legacy engine)
            ├─ grooveHarmonics.ts:144-155  phrase===false → −20 groove points  (comment: "from measured evidence only")
            ├─ djSignatureEngine.ts:187-207,556-576   phraseAlignedRatio → traits "Phrase discipline" / "Off-phrase entries"
            ├─ transitionConfidence.ts:41,64   "Blend candidate", "the change landed on a phrase"
            ├─ soonosAi/adapters/mix.server.ts:51   shown as "Phrase aligned: Yes/No" evidence row
            └─ reportCoaching.ts:164-174   execution cluster → "set the cue on the downbeat, ride the bass swap over 16 bars"
```

Consequences:

- A number labelled "DSP_PLUS_AI" has no DSP input for this subcategory; its fallback (`beat_alignment`) measures phase modulo one beat, not phrase position.
- Prompt text itself says confidence and evidence are "model interpretation, not independent proof" (`analyze-mix`), but the downstream modules and several code comments describe the same fields as measured.
- The same is true of `phase_offset_ms`, `bpm_drift_bpm`, `harmonic_clash`, `eq_clash_band` and `level_jump_db` inside `transitions[].evidence`. Measured DSP values exist elsewhere (`dsp_measurements`), but the per-transition evidence object is model-filled.

This is the gap the knowledge engine should close first, before adding any new signal.

### 2.4 Existing DJ knowledge surfaces (inventory)

| Surface | Shape | Versioned? | Machine-readable evidence requirement? |
|---|---|---|---|
| `analyze-mix` prompt (checklists, rubric anchors, transition evidence schema) | free text + JSON shape | pinned model/scale version only (`ARTISTIC_SCALE_VERSION`) | no |
| `src/lib/scoring/rules.ts`, `detectors.ts`, `helpers.ts` (gates, penalties, `STYLE_PROFILES`, `FORMAT_MODIFIERS`) | TS closures | git | partial (reads subscores) |
| `categoryEngineV7R.ts` (`CATEGORY_SPEC_V7R`, `AI_SOURCES`) | declarative TS with source labels | git | closest existing precedent: priority-ordered source lists |
| `djSignatureEngine.ts` trait catalog | declarative array: id, dimension, kind, polarity, description, `detect(m)` | git | yes, but over aggregated ratios |
| `reportCoaching.ts` clusters | root problem, subIds, action, exercise, successMetric, minutes | git | maps to subcategory ids |
| `banger/scoring.ts` `GENRE_TARGETS`, `detectStyleProfile` | genre tolerances | git | measured BPM/LUFS/PLR |
| DB: `scoring_rules`, `scoring_rule_history`, `scoring_config`, `dataset_rulesets`, `dataset_ruleset_rules`, `learning_proposals`, `dsp_config_versions` | rows with status, history, approvals | yes | numeric thresholds only |
| `soonos-dj-skills/skills/*/SKILL.md` (14 skills) | Markdown, CC BY 4.0 | git | no; they cite MCP tools by name |
| `producerCoach.server.ts`, `homeCoach.functions.ts`, `chat-mix`, MCP tool descriptions | prompts | git | no |

Good existing principles to keep: `styleShift.ts` ("scoring an intention as if it were an error" is the mistake to avoid), `transitionConfidence.ts` tiers, `AGENTS.md` ("never rescore a mix in chat", "report not_available instead of guessing").

### 2.5 Existing schemas and contracts to reuse (no new store needed for slice 1)

| Need | Existing home |
|---|---|
| Evidence output per mix | `mix_reports.detailed_analysis` (jsonb). Precedent for additive shadow keys: `dsp_v2_shadow`, `style_shadow_v1`, `energy_dips_measured` |
| Feature flags / modes | `app_config` key/value (`music_brain_mode`, `music_brain_search`, `music_brain_budget`, `user_context_weights`); missing = off |
| Versioned calibrated thresholds with approval | `dsp_config_versions` (version, previous_version, status, promotion_mode, approved_by, backtest_run_id) |
| Human labels | `dsp_calibration_labels` (real_transition, classification_correct, worth_mentioning_to_dj, event type/context) and `src/lib/learning` observations (`dj_verdict`, `soonos_verdict`, `intentional`) |
| Proposals to change rules | `learning_proposals` (target_kind, current/proposed value, evidence, status, decided_by) |
| Personalization | `user_context_signals` / `user_context_items` (namespace dj, persistent vs intent), `dj_signature_profiles/snapshots` |
| Exercises delivered to a DJ | `coach_actions` (title, deliverable, estimated_time, why_it_matters, expected_impact, feedback) |
| External read contract | MCP tools in `src/lib/mcp/tools`: `get_mix_analysis`, `get_coaching_context`, `get_progression`, `get_signature`, `list_mixes`, `audio-*`. Read-only, RLS as the signed-in DJ |
| Offline test harness | `docs/dsp-lab` (61 synthetic fixtures, registry with split-leak checks, annotation format with kappa/ICC) and `docs/deep-mix-intelligence/*-lab` (freeze → lock config → one holdout look) |

### 2.6 Integration opportunities with the Skill Factory

The Skill Factory (#122) is a governance layer: contract v0.1 (ID, owner, version, inputs/outputs, allowed tools, approval gates, fixtures, evaluation, rollback), lifecycle `candidate → tested → reviewed → approved → enabled` with immutable versions and rollback pointers, a 10-gate evidence rubric, and a learning loop that proposes changes only through reviewable PRs with regression fixtures.

- **Reuse, don't duplicate:** DJ Knowledge Modules adopt that lifecycle, version and rollback vocabulary verbatim. The registry stays the discovery index; modules are the source of truth for DJ rules.
- **Export direction:** public `soonos-dj-skills` text can later be generated from, or checked against, modules. Example: the `dj-transition-coach` rule "seconds = bars × 240 / BPM; 16 bars at 120 BPM = 32 s" becomes a shared fixture so every surface gives identical numbers.
- **MCP:** later, additive `rule_verdicts[]` in `get_mix_analysis` / `get_coaching_context`. The skills already require "never infer a cue timestamp from an overall score" and separating SOONOS observation from recommendation, which matches the provenance model below.
- **Dependency risk:** PR #123 is a draft and runtime import is blocked until #104 passes. The slice reuses the contract vocabulary and imports no Skill Factory code.

---

## 3. Capability and gap matrix (Deliverable 2)

Status key: **P-score** feeds the published score · **P-evidence** persisted and shown, no score · **Shadow** computed, not shown · **Client** browser only · **Lab** offline only · **Probe** admin test only · **Absent**.

### 3.1 Capabilities

| Capability | Status | Resolution and limits | Accuracy evidence |
|---|---|---|---|
| Loudness, clipping, level jumps | P-score | not BS.1770 LUFS; mono downmix | DSP Lab W5: gap −6 to +3.6 LU on synthetic; one-channel clipping read as 0 |
| Local tempo (80–200 BPM folded) | P-evidence | 8 s windows, 1 s lattice; half/double folded away | none on real music |
| Beat-phase offset across a boundary (beatmatch) | P-score (ceiling) | modulo one beat; 1 s lattice | DSP Lab: tempo-dependent bias on perfect synthetic grids (20 ms at 100 BPM, 38 ms at 124, 2.4 ms at 132, 15.2 ms at 140); 201 ms alias at 130 BPM with off-beat bass |
| Absolute beat timestamps | Client (loops only) | max 64 returned | rhythm-lab holdout (synthetic): F1 0.29 at 50 ms |
| Downbeat / bar phase | Client (heuristic) / Lab | one of 4 phases by low-end flux | rhythm-lab candidate (synthetic): F1 0.965 on 4-pulse accents, abstains on ambiguous; loop baseline 2/8 phases correct. Lab verdict NO-GO |
| Phrase boundaries (8/16/32 bars) | **Absent** (LLM boolean only) | | none |
| Track sections | Client | bars, change points, evidence only | none published |
| Mix sections | **Absent** | | none |
| Key / Camelot | Probe | 30 s windows, 1/min | none; module has self-tests |
| Energy dips, style shifts | P-evidence (+ score on single-pass path) | ≥40 s events | style shift validated on 6 mixes |
| Transition zones | Shadow + Lab | 12–90 s zones | synthetic only (V2 F1 above) |
| Transition list in reports | P-evidence | LLM-listed, tier-gated | prior audit: model confidence "not independent proof" |
| Track ID / tracklist in a mix | **Absent** | ACRCloud secrets exist, no code; AudD only in Playlist Extractor | n/a |
| Stems / vocal activity | Paid external | `separate-stems` calls Demucs on Replicate | excluded by the no-paid-API constraint |
| Catalogue BPM/key | P-evidence | Music Brain gap-fill, provenance kept | provider-dependent |
| Human labels | Data | `dsp_calibration_labels`, learning observations | no phrase labels exist |

### 3.2 Which DJ rule families the existing signals can support

| Rule family | Supported today? | What it needs |
|---|---|---|
| Beat alignment at the blend | **Yes** | existing `grid_break_ms`, `grid_conf` (carry the known bias caveats) |
| Tempo drift across the blend | **Yes** | `bpm_before/after`, `bpm_delta_pct` |
| Level / loudness jump at handoff | **Yes** | `level_step_db` |
| Hard cut vs blend | **Partly** | `spectral_discontinuity` + level step + candidate length; threshold calibration |
| Energy plateau / sustained loss | **Partly** | dips are ≥40 s, too coarse for phrase-scale (8 bars ≈ 15 s at 128 BPM) |
| Intentional genre turn (artistic exception) | **Partly** | `styleShift` as an exception *candidate* only |
| EQ clash band | **Partly** | LLM today; band energy overlap in the zone is measurable from the 8 bands |
| Key compatibility of adjacent tracks | **Needs wiring** | `keyDetect` exists; needs transition-aligned windows and per-side attribution; catalogue key for Build My Set |
| Bar-phase alignment | **New DSP** | metrical-level (downbeat) estimate per side |
| Entry/exit on 8/16/32-bar phrase | **New DSP** | bar grid + bar-level change points around each transition |
| Overlap length in bars | **New DSP** | transition start/end in bars (current zones are 12–90 s and centred on a 1 s lattice) |
| Bass-swap timing | **New DSP, hard** | low-band handoff inside a two-track mixture; no stems allowed |
| Vocal overlap | **Out of scope** | needs stems (paid) |
| Track-selection fit, set arc (Build My Set) | **Partly** | catalogue BPM/key yes; energy per track is unverified |
| Crowd reaction | **Not measurable** | keep as clearly labelled model observation |

---

## 4. Proposed DJ Knowledge Schema (Deliverable 3)

### 4.1 Design principles

1. **One store.** Modules are JSON files in git (review = approval trail, as in the Skill Factory). Runtime activation is an `app_config` key (default off). Verdicts go into the existing `detailed_analysis` jsonb under one additive key. No table, service or registry is added.
2. **Provenance is part of every evidence item.** `measured_dsp`, `measured_client`, `catalogue_metadata`, `declared_by_dj`, `human_label`, `model_estimated`.
3. **Abstention is a verdict.** `pass | fail | observation | abstain | not_applicable | exception_candidate`.
4. **Hard rule:** a rule can return `fail` only if every `decisive` evidence item is `measured_*` or `human_label` and above its threshold. `model_estimated` evidence can corroborate or yield `observation`, never `fail`.
5. **Intent is never asserted.** An exception pattern yields `exception_candidate` with wording that asks, not accuses.
6. **Scoring is opt-in per rule** and defaults to never.
7. **Reuse existing vocabularies:** genre profiles reference existing `STYLE_PROFILES` keys and style ids rather than redefining genres; confidence tiers default to the existing 75/50 and 0.35/0.65 constants.

### 4.2 Module and rule shape

```ts
interface KnowledgeModule {
  id: string;                         // "phrase-mixing"
  version: string;                    // semver, immutable once reviewed
  lifecycle: "candidate"|"tested"|"reviewed"|"approved"|"enabled"|"disabled"; // Skill Factory
  owner: string; reviewers: string[]; // DJ panel + CTO
  rollback_to: string | null;
  sources: Source[];                  // who decided this rule: panel decision, own recording, public doc; no copied text
  signals: Record<string, SignalRef>; // adapter map, see 4.3
  rules: Rule[];
}

interface Rule {
  id: string;                         // "PM-002"
  statement: string;                  // one sentence, DJ language
  applies_to: ("mix_transition"|"track"|"set_plan")[];
  required_evidence: {
    signal: string;                   // key in module.signals
    role: "decisive" | "supporting" | "context";
    min_provenance: Provenance[];     // e.g. ["measured_dsp"]
    min_confidence?: number;
    max_age_version?: string;         // evidence producer version
  }[];
  thresholds: { pass?: Cond; fail?: Cond; abstain_below_confidence: number };
  genre_interpretation: {
    profile_ref: string;              // existing STYLE_PROFILES / style id
    applies: boolean;                 // false => not_applicable
    parameter_overrides?: Record<string, number>;
    reviewed: boolean;                // false until a DJ panel signs it
  }[];
  artistic_exceptions: {
    id: string;
    detect: Cond;                     // measurable signature only
    outcome: "exception_candidate" | "suppress";
    wording: "ask_if_intentional";
    min_evidence: string[];
  }[];
  scoring_eligibility: "never" | "shadow_only" | "eligible_after_gate";
  gate?: { holdout_precision: number; coverage: number; replay_identical: true; approver: string };
  coaching: Record<Verdict, { headline_key: string; why: string; listen_for?: string; action?: string; claim_strength: "measured"|"estimated" }>;
  exercises: Exercise[];
  fixtures: Fixture[];                // at least one per verdict kind, including abstain and exception
}

interface Exercise {
  id: string; goal: string; minutes: number;
  params_from_evidence: string[];     // bpm, bars → seconds = bars*240/bpm
  select_when: Cond;                  // user_context / recurring issues
  retest: { rule: string; success: Cond };   // re-evaluated on the next upload
}
interface Fixture {
  id: string; kind: "synthetic"|"annotated"|"golden_report";
  input_ref: string; expect: { verdict: Verdict; reason?: string };
}
```

### 4.3 Signal registry (how existing evidence is reused unchanged)

Each module maps a signal id to a path in an existing output, a provenance and a producer version. The adapter reads existing `detailed_analysis`; no producer changes in slice 1a.

```json
"signals": {
  "grid_phase_ms":      { "path": "dsp_v2_shadow.replay_grid_points[*]", "provenance": "measured_dsp", "unit": "ms (mod 1 beat)" },
  "grid_confidence":    { "path": "dsp_measurements.grid / dsp_v2_shadow.events[*].confidence", "provenance": "measured_dsp" },
  "transition_zone":    { "path": "dsp_v2_shadow.candidates[*]", "provenance": "measured_dsp", "span": ["startSec","endSec"] },
  "llm_phrase_aligned": { "path": "transitions[*].evidence.phrase_aligned", "provenance": "model_estimated" },
  "bar_phase_offset":   { "path": "dj_knowledge_shadow.phrase_probe_v0[*].bar_phase_offset", "provenance": "measured_dsp", "since": "increment 1b" }
}
```

### 4.4 Example rule (hypothesis values, unreviewed)

```json
{
  "id": "PM-002",
  "statement": "The incoming track's first phrase start lands on the outgoing track's phrase grid.",
  "applies_to": ["mix_transition"],
  "required_evidence": [
    { "signal": "bar_phase_offset", "role": "decisive", "min_provenance": ["measured_dsp"], "min_confidence": 0.65 },
    { "signal": "entry_offset_bars_mod8", "role": "decisive", "min_provenance": ["measured_dsp"], "min_confidence": 0.65 },
    { "signal": "llm_phrase_aligned", "role": "supporting", "min_provenance": ["model_estimated"] }
  ],
  "thresholds": {
    "pass":  "abs(entry_offset_bars_mod8) <= 0.5 && abs(bar_phase_offset) <= 0.1",
    "fail":  "abs(entry_offset_bars_mod8) >= 2 && confidence >= 0.65",
    "abstain_below_confidence": 0.5
  },
  "genre_interpretation": [
    { "profile_ref": "grooveStyles",    "applies": true,  "reviewed": false },
    { "profile_ref": "narrativeStyles", "applies": true,  "parameter_overrides": { "unit_bars": 16 }, "reviewed": false },
    { "profile_ref": "open_format_hiphop", "applies": false, "reviewed": false }
  ],
  "artistic_exceptions": [
    { "id": "hard_cut", "detect": "overlap_bars < 1 && level_step_db >= 6 && spectral_discontinuity >= 0.25", "outcome": "exception_candidate", "wording": "ask_if_intentional" }
  ],
  "scoring_eligibility": "never",
  "fixtures": [
    { "id": "pm002-aligned-16",   "kind": "synthetic", "expect": { "verdict": "pass" } },
    { "id": "pm002-off-by-3-bars","kind": "synthetic", "expect": { "verdict": "fail" } },
    { "id": "pm002-ambiguous-metre","kind": "synthetic", "expect": { "verdict": "abstain", "reason": "ambiguous_metrical_level" } },
    { "id": "pm002-hard-cut",     "kind": "synthetic", "expect": { "verdict": "exception_candidate" } }
  ]
}
```

Thresholds above are proposals to be set from the annotated holdout, not facts.

### 4.5 Regression tests

- `fixtures[]` run in the existing Vitest suite (`src/**` and `supabase/functions/_shared/*.test.ts` are already included).
- A lint step fails the build if: a rule references an unknown signal; `scoring_eligibility` is not `never|shadow_only` without a `gate`; a rule has no `abstain` fixture; a `fail` rule has no `exception` fixture; coaching claims `measured` strength on a rule whose decisive evidence includes `model_estimated`.
- Version bump rule: a new module version must pass every fixture of its predecessor, or list an explicit `expected_change` with reviewer. This is the Skill Factory learning step 3–4 applied to rules.
- `golden_report` fixtures are frozen, de-identified `detailed_analysis` JSON files. They prove the adapter reads old reports and that the evaluator never alters published fields.

---

## 5. Integration architecture (Deliverable 4)

### 5.1 Data flow

```
producers (unchanged)                  adapter (new, pure)                evaluator (new, pure)           consumers
DSP chain  → dsp_measurements,         evidenceFromReport(detailed)  →   evaluate(module, evidence)  →   rule_verdicts[]
             dsp_v2_shadow, …          normalises to EvidenceItem{        returns Verdict + reasons       stored at
LLM        → transitions[].evidence      signal, value, span, provenance,   + exception candidates       detailed_analysis
catalogue  → Music Brain metadata        confidence, producer_version }                                   .dj_knowledge_shadow
user       → user_context_*                                                                                     │
                                                                                      renderCoaching(verdict) ◄─┘ (flagged, later)
```

- **Placement.** Offline first under `docs/dj-intelligence/` (same convention as the existing labs: never imported by runtime). After approval the pure code moves to `src/lib/djKnowledge/`. There is precedent for sharing pure TS between `src` and `supabase/functions/_shared` by relative import (for example `incidentPolicy`, `paymentAttribution` and `email-quota` are imported from `src`), so one implementation can serve browser, Worker and Deno. Import resolution under both toolchains is untested for a new module and is part of B2.
- **Switch.** `app_config.dj_knowledge_mode` (`off` default, `shadow`, later `surface`). Missing or invalid = off, the pattern used by `music_brain_mode`.
- **Compatibility.** The only new persisted data is one additive jsonb key. Published fields (`overall_score`, `v7_details`, `subscores`, `report_v2`), MCP outputs and PDFs are untouched until a flagged surface step.

### 5.2 Per-consumer contract

| Consumer | Reads | Writes | Rule |
|---|---|---|---|
| **Mix Analysis** | — | `dj_knowledge_shadow` (increment 1b, via a new shadow stage) | never touches score fields |
| **Music Brain** | catalogue BPM/key as `catalogue_metadata` evidence, only after SOONOS has resolved the track | nothing | Brain stays the global graph; no DJ rules stored there; no new Brain call |
| **Ask SOONOS** | verdicts through the existing mix adapter and Context Engine | nothing | wording follows `claim_strength`; no re-scoring in chat |
| **DJ Signature** | verdicts; prefers measured over `llm_phrase_aligned` when both exist | nothing | trait evidence cites rule ids; signature versions change when the source changes |
| **My Sound Evolution** | rule pass/abstain rates per mix over time (`get_progression`) | nothing | measured rules only; minimum sample size; abstain is never counted as pass |
| **Build My Set** | set-plan rules over catalogue BPM/key (tempo steps, key adjacency, bar-count arithmetic for suggested overlaps) | nothing | no phrase *judgement*, only planning cues |
| **Learning Sessions** | DJ verdict vs rule verdict, `intentional` flag | `learning_proposals` for threshold changes | proposals land as PRs against module files, never auto-applied |
| **Skill Factory / public skills / MCP** | module lifecycle, fixtures | generated skill text, additive MCP field (later) | gated by #104 and owner approval |

---

## 6. Phrase Mixing Intelligence — first vertical slice

### 6.1 Rules (module `phrase-mixing` v0.1, all `scoring_eligibility: never`)

| ID | Rule | Increment | Evidence needs |
|---|---|---|---|
| PM-000 | A phrase claim from the model is an observation, not a measurement | **1a** | `llm_phrase_aligned` (model_estimated) |
| PM-001 | A bar grid is available around the transition (prerequisite, else abstain with a reason) | 1b | local tempo both sides, beat-phase confidence, bar-phase confidence |
| PM-002 | Incoming phrase start lands on the outgoing phrase grid (offset in bars mod 8; unit per genre profile) | 1b | `bar_phase_offset`, `entry_offset_bars` |
| PM-003 | Overlap length expressed in bars (informational; fails only at extremes) | 1b | transition start/end in bars |
| PM-004 | Bass swap near a bar or phrase line | later | low-band handoff, hard in a mixture; not in this slice |
| PM-005 | Hard cut / echo-out / drop-swap recognised as an exception candidate, never as "intent confirmed" | 1b | level step, spectral discontinuity, overlap bars |

### 6.2 Increment 1a — no new DSP

Adapter + evaluator over today's reports. For every mix with `transitions[].evidence.phrase_aligned`, PM-000 yields `observation` with `claim_strength: estimated`, and records which evidence was measured (grid phase, tempo drift, level step) versus model-filled. Value:

- exposes the provenance gap on real reports in shadow, quantifying how many transitions have only model-estimated phrase claims;
- proves schema, lint, evaluator, adapter and fixtures end to end with zero production effect;
- gives the DJ panel concrete outputs to review before any DSP work.

### 6.3 Increment 1b — minimal new DSP (offline lab first)

Constraints: pure TypeScript, existing `FrameFeatures` (flux, dB, 8 bands at 20 ms), no new decoder, FFT, model, API or package.

1. **Windowing.** For each transition candidate, take a window on the *outgoing* side ending at the zone start and one on the *incoming* side starting at the zone end (each 16–32 s, bounded to ≤64 candidates per mix, mirroring the V3 lab's group budget).
2. **Local beat grid per side.** Refine period and phase by sweeping ±4 BPM around the existing `bpm_before/after` and folding flux (the `fitGrid` approach in `structure.ts`), with a first-half/second-half consistency check. Output sharpness and drift.
3. **Bar phase (downbeat) per side.** Accumulate low-band flux (bands 0–1) over the four beat phases. Accept only if the best phase exceeds the runner-up by the rhythm-lab ratio (>1.65) and agrees across halves; otherwise abstain with `ambiguous_metrical_level`. No metrical guess is ever made from tempo alone.
4. **Bar-level change points.** Aggregate per-bar low / mid / high energy, dB and onset density from the frame features; reuse the `structure.ts` change-point logic (4/8-bar median windows, ≥2 feature groups, spacing, `rejected[]` with reasons).
5. **Quantities.** `bar_phase_offset` (fraction of a bar between the two grids on the mix clock), `entry_offset_bars_mod8/16/32` (incoming first change point vs outgoing phrase grid), `overlap_bars`.
6. **Output.** `dj_knowledge_shadow.phrase_probe_v0[]` with provenance `measured_dsp`, per-item confidence and abstain reasons.

### 6.4 Known limits to test before believing it

- It reuses the same family of estimator that shows tempo-dependent bias and a 130 BPM alias on perfect synthetic grids (DSP Lab). Step 0 of the lab quantifies this and decides which tempi are supported.
- During a blend the audio is a two-track mixture; each side is therefore read away from the overlap and the offset is extrapolated across it. Tempo changes or loops inside the overlap invalidate it, so drift checks must abstain.
- 4/4 only. Half/double-time and non-4/4 abstain.
- Candidate centres sit on a 1 s lattice with 5 s smoothing, while a bar is ~1.9 s at 128 BPM. The probe therefore must not trust candidate centres to bar precision; it re-derives positions from the bar grid.
- The rhythm lab's candidate is synthetic-only and ended NO-GO (for example 37 pulse emissions on an off-beat case whose ground truth was not identifiable, and full abstention, 0/38 beats, on syncopated material). Real-music behaviour is unknown.

### 6.5 Proposed go / no-go gates for moving 1b from offline to shadow (to be approved)

On a frozen annotated holdout (≥60 transitions, ≥2 annotators, κ ≥ 0.6 on the phrase-alignment label):

- ≥90% of `fail` verdicts agree with annotators (report the lower confidence bound);
- ≥85% of `pass` verdicts agree;
- non-abstain coverage ≥40% (below that the probe stays observation-only);
- replay of ≥200 frozen reports leaves every published field byte-identical;
- measured CPU fits inside the existing extras budget.

---

## 7. Prioritised implementation backlog (Deliverable 5)

All "offline" items change nothing in djmxr runtime. Effort in ideal engineer-days.

| ID | Item | Phase | Depends on | Effort | Acceptance |
|---|---|---|---|---|---|
| B0 | Decisions D1–D6 recorded on the tracking issue | 0 | CEO | 0.5 | written answers |
| B1 | Provenance map of existing evidence fields + typed `evidenceFromReport` adapter + `golden_report` fixtures | A, offline | D3 | 3–4 | all fields classified; adapter reads ≥20 frozen reports |
| B2 | Knowledge schema v0.1 (zod/JSON Schema), loader, lint rules of 4.5 | A, offline | D1 | 4–6 | lint rejects each forbidden case; fixtures run in Vitest |
| B3 | Pure evaluator with abstain/exception semantics + golden tests | A, offline | B2 | 4–5 | all verdict kinds covered; `fail` impossible on model-only evidence (test) |
| B4 | `phrase-mixing` v0.1 module (PM-000…005 text, hypothesis thresholds, coaching, exercises) authored with a DJ reviewer | A, offline | B2 | 3–4 + 1–2 reviewer | module `tested`; panel notes recorded |
| **Increment 1a complete** (B1–B4) | | | | **14–19** | PM-000 verdicts on frozen reports; zero production change |
| B5 | Annotation protocol (reuse DSP Lab W6 guide/format), consent and rights check, annotate 60–100 transitions × 2 annotators | A | **D2** | 1–2 dev + 4–6 annotator days | κ ≥ 0.6 or protocol revised |
| B6 | Phrase probe lab: synthetic fixtures (8/16/32-bar arrangements, off-phrase entries, drift, hard cuts, silence, half/double) + candidate; freeze → lock → one holdout look, rhythm-lab protocol | A, offline | B2, D6 | 10–15 | RED/GREEN recorded; configs locked before holdout |
| B7 | Real-corpus evaluation and go/no-go report against 6.5 | A | B5, B6 | 3–5 | report with abstain/coverage, no tuning on holdout |
| **Gate: approval to touch production code** | | | | | |
| B8 | Shadow `phrase` stage in `dsp-finalize` extras behind `dj_knowledge_mode=shadow`; extras RPC key + migration; bounded work | B, prod-touching | B7, **D5** | 6–9 | no change to published fields on replay; stage failures never block publish |
| B9 | Shadow review view inside the existing DSP Lab admin page; labels into `dsp_calibration_labels` | B | B8 | 3–4 | reviewers can compare verdict vs label |
| **Slice through shadow** (B1–B9) | | | | **37–54** | |
| B10 | Coaching surface behind flag: report, Ask, exercises into `coach_actions`, provenance wording | C | B9, **D4** | 6–8 | wording follows `claim_strength`; DJ panel sign-off |
| B11 | DJ Signature, Sound Evolution, Learning consume verdicts; versioned signature source switch | C | B10 | 4–6 | signature changes tracked by version |
| B12 | Skill Factory export: generate/validate public skill text; additive MCP `rule_verdicts[]` | C | #123 merged, #104 | 3–5 | shared fixtures pass across surfaces |
| B13 | Scoring-eligibility review for any rule | — | separate corpus comparison + approval | not estimated | out of scope here |
| **Total** (B1–B12) | | | | **50–73** | |

Priority logic: B1–B4 first because they are cheap, risk-free, and surface the provenance problem on real data; B5 starts in parallel as soon as D2 is answered because it is the long pole.

---

## 8. Test and validation strategy (Deliverable 6)

| Layer | What | Where / how |
|---|---|---|
| 1. Schema + lint | forbidden combinations (4.5) fail CI | Vitest, existing `typecheck.yml` |
| 2. Evaluator golden tests | every verdict kind; `fail` unreachable from model-only evidence; abstain on missing/low-confidence; exception paths | Vitest, pure |
| 3. Adapter compatibility | frozen de-identified `detailed_analysis` from several `pipeline_version`s produce stable evidence; published fields byte-identical before/after | `golden_report` fixtures |
| 4. Synthetic DSP fixtures | reuse DSP Lab synth (61 fixtures) and the rhythm-lab corpus (54, 18/18/18); add phrase-structured arrangements, off-phrase entries, drift, loops, half/double, silence. Fixture identities and hashes pinned; split-leak checks via the DSP Lab registry | `docs/dsp-lab`, new lab directory |
| 5. Real annotated holdout | frozen before any candidate; config locked; **one** holdout look; metrics: precision of `fail`, agreement of `pass`, coverage, abstain rate per reason, boundary error in bars, inter-annotator κ | rhythm-lab / transition-v2 protocol |
| 6. Non-regression of production | replay ≥200 reports: every score field identical; `dj_knowledge_mode=off` identical to today | scripted replay |
| 7. Shadow in production | verdicts written, not shown; compare to human labels in the DSP Lab page; stage timeout/failure never blocks publish | after D5 |
| 8. Human review of wording | DJ panel checks coaching against false-accusation risk (an intentional move told off-phrase) | before any surface |
| 9. Learning loop | DJ-vs-SOONOS disagreements become `learning_proposals` and PR-based threshold changes with old+new fixtures | existing flywheel |

Caveat: synthetic results validate code paths and failure handling, not musical accuracy. The existing labs say this repeatedly and this proposal repeats it: no accuracy claim is allowed without layer 5.

---

## 9. Estimated development effort (Deliverable 7)

| Block | Engineer-days | Notes |
|---|---|---|
| Increment 1a (B1–B4) | 14–19 | no production change |
| Corpus and lab (B5–B7) | 14–22 dev, plus 4–6 annotator-days | long pole is corpus authorization |
| Shadow integration (B8–B9) | 9–13 | needs D5, security/ops review, replay |
| **To a shadow-mode slice** | **37–54** | about 8–12 calendar weeks for one engineer, annotation in parallel, assuming D2 is answered in the first two weeks |
| Surfaces and consumers (B10–B12) | 13–19 | |
| **Total** | **50–73** | |

Excluded: any scoring change (B13), new genres beyond the reviewed set, PM-004 bass-swap, key-compatibility wiring, anything needing stems or track ID. Estimates come from comparison with the sizes of existing modules (`structure.ts` 271 lines, `transitionCandidates.ts` 154, `energyDips.ts` 303, the offline labs) and are not measured.

---

## 10. Constraint compliance

| Constraint | How it is met |
|---|---|
| Reuse existing architecture | detailed_analysis jsonb, `app_config`, `dsp_config_versions` pattern, `coach_actions`, `user_context_*`, MCP tools, DSP Lab, finalize extras |
| Avoid duplicate services and knowledge stores | no new table/service/registry; modules in git; Skill Factory lifecycle reused; Music Brain and Musical Brain stay out of the rule store |
| No new infrastructure without CEO approval | none proposed. B8 adds a stage inside the existing `dsp-finalize` and needs D5 first |
| No additional paid API usage | none. Essentia/Beat This!/madmom would also need a Python service and licence review. ACRCloud, AudD and Replicate Demucs excluded |
| No automatic modification of production scoring | every rule `never` or `shadow_only`; eligibility needs a gate, replay-identical proof and named approver |
| No production deployment | nothing deployed or changed; increment 1a and the lab are offline; B8+ gated |
| Do not infer artistic intent without evidence | exceptions only as `exception_candidate` from measurable signatures; wording asks; default abstain |
| Preserve Mix Analysis compatibility | additive jsonb key only; adapter tested on frozen old reports; flag default off |

---

## 11. Risks and open questions

**Risks**

1. **No real annotated corpus** (open since the 29 Nov audit). Without D2 the slice stops at the offline lab.
2. **Estimator bias.** Grid measures show known tempo-dependent bias on synthetic grids; the probe may only be reliable on some tempi. Mitigation: step 0 quantification, abstain by tempo range.
3. **Overfitting to synthetic data.** The labs' own holdouts share synthesis families across splits.
4. **Authored DJ craft may be wrong or genre-biased.** Phrase units (8/16/32), bass-swap norms and exceptions are hypotheses until a DJ panel marks them `reviewed`. The repo has been through this once: grid-break and clipping penalties were removed because they scored genre style and encoding artefacts as DJ error (`categoryEngineV7R.ts`, `styleShift.ts` header).
5. **Auto-deploy.** djmxr backend edits can auto-deploy; keep everything offline until D5 and use the flag default off.
6. **Visible-wording change** (D4): today the report and Ask present model phrase claims as facts. Relabelling them is the right fix but is user-visible and separate from this slice's shadow work.
7. **DJ Signature drift:** switching `phraseAlignedRatio` from model to measured changes users' signatures; version it.
8. **Skill Factory not merged:** vocabulary reuse only.

**Open questions for the CEO**

1. D3: is my reading of "Music Brain" (catalogue service, not a rule store) and "Learning Sessions" (`src/lib/learning` + daily drill) right?
2. D2: who annotates, and which recordings may be used (reference mixes in `reference_dj_mixes` need a rights check)?
3. Should `scoring_eligibility` ever be allowed for phrase rules, or is phrase permanently coaching-only?
4. Who is the DJ reviewer for `reviewed: true` genre profiles?

---

## 12. What I did not verify

- Live database contents, production flags in `app_config`, traffic split between the single-pass and staged DSP paths, and real report shapes. Everything is from source.
- The external Music Brain service code (separate repo) and `jdadahan/soonos-company` (not attached).
- Whether `src/lib/scoring` (v52) still influences published scores.
- Whether energy dips affect the published score on the staged path (read as reporting-only; confirm).
- Accuracy of any DSP measure on real music. None is measured anywhere in the repo.
- Skill Factory PR #123 beyond its contract, README, learning and fixtures docs; `separate-stems` internals; `dsp-key-probe` behaviour at runtime.
- I ran no tests, typecheck or builds in djmxr. File counts (462 `*.test.ts` files in `src` and `_shared`) are from `find`.
