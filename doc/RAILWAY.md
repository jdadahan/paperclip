# Paperclip on Railway

## Isolated staging

Use one app service with the repository root as its build context and `/railway.toml` as its config file. Connect a reviewed commit from the recovery branch. Keep automatic deployments off during recovery. Clear any package-only watch patterns and legacy build, start and pre-deploy command overrides on this isolated app service. The root Dockerfile builds and serves both the UI and API.

Use an isolated PostgreSQL service with its own persistent data and private networking. Give Paperclip a single replica and a dedicated volume mounted at `/paperclip`. The volume holds local uploads and instance state, including the default encryption key. Keep database and app volumes separate.

Configure these variables on the isolated app service.

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Railway reference to the isolated PostgreSQL service's private connection URL, such as `${{Postgres.DATABASE_URL}}` |
| `BETTER_AUTH_SECRET` | Stable, randomly generated secret in Railway |
| `PAPERCLIP_PUBLIC_URL` | Canonical HTTPS origin through the approved access path |
| `PAPERCLIP_ALLOWED_HOSTNAMES` | `healthcheck.railway.app`, plus any additional verified ingress hostnames if needed |
| `PAPERCLIP_DEPLOYMENT_MODE` | `authenticated` |
| `PAPERCLIP_DEPLOYMENT_EXPOSURE` | `private` |
| `PAPERCLIP_STORAGE_PROVIDER` | `local_disk` |
| `SERVE_UI` | `true` |
| `HEARTBEAT_SCHEDULER_ENABLED` | `false` during recovery |

Railway supplies `PORT`. The app binds to `0.0.0.0`. The private exposure setting checks request hostnames. Use private ingress or an access-controlled gateway for network access. Keep the health-check hostname on the allowlist and keep the auth origin scoped to the browser origin. Use the [bootstrap procedure](DEPLOYMENT-MODES.md) in a private operator session, then verify the intended signup policy. Store credentials and invite URLs in approved private channels.

Before the first app start, confirm the mounted directory is writable by the image's `node` user. The entrypoint initializes the mount root for an empty, root-owned mount that the `node` user cannot write to. On nonempty mounts, startup rejects changes from the image UID/GID. Back up the volume and migrate ownership separately if its contents require a different runtime identity. Verify the app can write uploads and its key after boot.

## Acceptance checks

- Confirm Railway activates the deployment for the expected commit and `GET /api/health` returns 200 through the Railway health-check host.
- Confirm the UI loads, an unauthenticated call to `/api/companies` is denied, an authenticated operator sees `bootstrapStatus=ready` and `authReady=true`, and a non-admin cannot perform an instance-admin action.
- Create a synthetic record and upload an attachment. Restart PostgreSQL and replace the app container with the same mounts. Read back both items and compare the attachment checksum. Interrupt only the isolated DB, confirm health returns 503, then restore connectivity and confirm recovery.
- In a synthetic company with runtime credentials absent, verify hire approval, budget pause, operator stop, and the denial of new runs after a stop. Use an inert adapter for any controlled execution test.
- Record the deployed revision, image digest, resolved tool versions, and outcomes on [Mission 00A](https://github.com/jdadahan/djmxr/issues/104).

## Back up and roll back

1. Record the active deployment ID, commit and image digest, PostgreSQL major version, and references to the service configuration and secrets. Quiesce writes for a consistent recovery point.
2. Take a PostgreSQL logical dump with a compatible `pg_dump --format=custom --no-owner --no-privileges` client using the private connection, and an encrypted snapshot or archive of `/paperclip`. Retain both as a pair in approved storage. Preserve the encryption key, volume metadata and stable auth secret. Restrict access and record checksums.
3. Verify the archive listing with `pg_restore --list` and rehearse restoration into a fresh isolated database and a separate volume. Validate auth, the synthetic record, and the attachment checksum.
4. On a failed rollout, preserve the failed deployment's evidence and pause writes. Redeploy the last known-good revision or image only after confirming schema compatibility. If migration changed compatibility, restore the matched backup pair into separate targets, reconnect an isolated instance, and rerun the acceptance checks before switching traffic. Keep original volumes and backups for recovery.

## GitHub to Codex

Use the native Codex GitHub integration with a Codex Cloud environment mapped to `jdadahan/paperclip`. Keep production credentials out of that environment and limit its access to the repositories needed for the work.

ChatGPT records the authorized task and acceptance criteria in the master ticket, then posts one `@codex` instruction with the ticket link and expected revision on the relevant Paperclip PR. The PR comment carries the full instruction, so the operator does not have to copy it. Start with a read-only smoke test. Record the comment URL, bot response, checkout revision and task or run link in issue #104. Treat acknowledgements and environment setup replies as delivery evidence. Require the expected response and matching revision as execution evidence. Keep a single dispatch per task and preserve PR review as the merge and deployment gate.
