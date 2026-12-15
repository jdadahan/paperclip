# SOONOS — état des 4 chantiers et reprise (2026-12-15)

Source unique de suivi : tickets canoniques `jdadahan/djmxr` (#124 CoS) + `soonos-company/MISSIONS.md`.
Aucun système parallèle créé. Preuves rejouées dans cette session (Claude Code cloud).

## Vérifié aujourd'hui
| Contrôle | Résultat |
|---|---|
| `node --test scripts/soonos-runner/runner.test.mjs` (paperclip) | 19/19 pass |
| `npm run test:reel-engine` (djmxr, PR #156 @ f301625) | 53 pass, 1 skipped (e2e opt-in), 0 fail |
| `soonos-company/scripts/verify-sync.sh` | OK, MISSIONS.md == 30 tickets ouverts |
| `POST https://soonos.life/mcp` / `/.well-known/oauth-protected-resource` | 401 / 200 (cohérent avec le reçu #132) |

## Chantiers
1. **Autonomous Company Engine** — runner GitHub→Claude Code prouvé (périmètre isolé, #127/#104, `scripts/soonos-runner/`). Reste : QA indépendante CTO sur le SHA; déclenchement planifié = nouvelle infrastructure (validation CEO requise); branche `locks` non créée (activation après merge de la PR gouvernance). **Bloqué CEO/CTO**.
2. **Musical Brain Everywhere** — MCP prod répond (401 + metadata OAuth); événement `musical-brain-everywhere-mcp` reste `unverified`. Il faut un parcours réel (assistant → connexion SOONOS → 1 outil lecture seule) avec le compte de test; identifiants non disponibles dans cette session. PR #134 (consentement/annotations) en brouillon. **Bloqué : identifiants/CTO**.
3. **Autonomous CMO** — mandat #117 : envois et reçus tenus par les agents existants (ChatGPT/Paperclip). Aucun runtime CMO natif côté Claude; pas de nouvelle dépense/schedule. Prochaine étape réalisable : Nadia/PostHog une fois accès vérifié (#107). **Non démarrable sans accès**.
4. **Instagram Growth Engine** — moteur Reels (PR #156) + registre skills (soonos-company #8) construits et testés hors ligne; 7 vidéos de test refusées par la QA (`unverified_release`), comme voulu. Reste : release vérifiée → texte de grant → CEO le poste; éligibilité Trial Reels et noms de champs de l'export Nadia à confirmer côté Nadia. Aucune publication/DM.

## Décisions réellement nécessaires (CEO)
- Autoriser (ou non) un déclencheur planifié du runner (nouvelle infra).
- Fournir un accès de connexion test SOONOS via le formulaire sécurisé pour clore la preuve MCP.
- Valider/merger les PR brouillon (#156, #134, soonos-company #8/#9) — jamais fait ici.

## Reprise
Relire #124/#132 puis `MISSIONS.md`; relancer les 3 commandes ci-dessus; ne rien déclarer fait sans reçu.
