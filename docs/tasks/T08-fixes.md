# T08 fixes: final cross-review (ChatGPT: deployment 48/100, fulfilment 57/100)

Full review: `docs/review/chatgpt-T08.md` (finding numbers as F1 to F28). Claude checked the quoted code and triaged. Do every item; "Not now" is deliberate. Still no server, domain, payment key or supplier key. Each item needs a test or a scripted check that fails before and passes after.

## Deployment safety

1. F1: `scripts/prod-local.sh` uses its own compose project name `podstore-prodlocal` (passed with `-p`), its own volumes and its own generated env file. It refuses to run if a compose project named `podstore-prod` exists on the machine or if `DOMAIN` in the env file is not `localhost`. `down -v` appears only for `podstore-prodlocal`. No script in the repository runs `down -v` against `podstore-prod`. A scripted check greps for this.
2. F9: production start-up rejects every value from `infra/.env.prod.example`: any secret containing `replace`, `changeme`, `example`, `placeholder` (case-insensitive, any separator), any secret under 32 characters, any two secrets with the same value, and the development database and Redis passwords. A test loads the real `.env.prod.example` and expects refusal naming each bad variable (names only, never values).
3. F23: every production safety switch fails closed: an unset or unparsable value is treated as the safe choice (`ALLOW_DRY_FULFIL`, `MERCHIZE_ALLOW_UNVERIFIED`, placeholder allowances, `DEMO_CATALOG`, `FULFIL_SUBMISSIONS`). The start-up log prints one line per switch with its effective value.
4. F21: the admin hostname block in `infra/Caddyfile` applies the same `ADMIN_ALLOW_IPS` matcher as the storefront hostname; when `ADMIN_ALLOW_IPS` is empty in production the admin host answers 403 and start-up prints a warning. The smoke test checks both an allowed and a refused address (use the `X-Forwarded-For` free method: a second curl through a container on a different network address).
5. F16: `backup.sh` and `restore.sh` read env files with a strict parser (no `source`, no `eval`): `KEY=value` lines only, quotes stripped, values with spaces, `#`, `$` and `=` preserved. Test with a file containing each of those.
6. F8, F17: private print files, manual bundles and customer uploads live under one durable data root (`/app/data/private` in the container, a named volume), not under `logs/`. The backup archives that root and the uploads, fails if an expected directory is missing, and writes counts and bytes per archive into `manifest.json`. With `STORAGE_PROVIDER=s3` the backup records the bucket and prefix in the manifest and prints that object storage must be versioned (it does not copy the bucket).
7. F6, F18: `restore.sh` restores into a new database (`<name>_restore_<timestamp>`), runs checks (migrations table present, row counts for orders, products and fulfilment requests printed and compared with the manifest), and only then, with `--switch`, stops backend server and worker, renames databases (old one kept as `<name>_before_<timestamp>`), and starts them again. Without `--switch` nothing live changes. The restore test covers both paths.
8. F7: after any restore the fulfilment switch is set to `paused` in the restored database and `restore.sh` prints the steps to reconcile payments and supplier orders made after the backup time before un-pausing. `docs/DEPLOY.md` gets a "Disaster recovery" section with those steps.
9. F19, F20: one script `scripts/deploy.sh` does a first deploy and an update from a clean checkout on a server: checks Docker and compose versions, builds tokens before the storefront image, passes `NEXT_PUBLIC_*` values as build args, starts data services, runs migrations as a one-off container before the app starts, provisions the Meilisearch scoped keys and the publishable key in order and writes them to the env file, then starts the apps and runs the smoke checks. `prod-local.sh` calls the same script with the local project name so the path is exercised.
10. F24: `docs/DEPLOY.md` documents update and rollback honestly: images are tagged with the git commit, the previous tag is kept, a backup is taken before migrations, rollback is "previous image plus restore of the pre-migration backup when a migration is not backward compatible". `deploy.sh rollback` restarts the previous image tag.
11. F28: containers run with `read_only: true` where the app allows (tmpfs for `/tmp`), `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, memory limits, and log rotation (`max-size`, `max-file`).
12. F22: a Playwright test runs the full `manual-test` buy flow against the production build with the production CSP header on (a local run with `NODE_ENV=production` semantics for headers but the test provider allowed by an explicit test-only switch that start-up refuses on any non-localhost `DOMAIN`), and fails on any CSP violation report in the console.
13. Found by Claude: in production mode the `/checkout` HTML still contains the word "placeholder" twice. Remove it from anything sent to the browser in production, including serialised data.

## Fulfilment correctness

14. F2: cancellation treats `submitting` and `submit_unknown` as "may be at the supplier": the result is `cancellation_needs_attention`, never a confirmed cancellation. A missing supplier reference is never proof that nothing was sent.
15. F3, F12, F13: re-route records its intent in a row first (`reroute` with steps and status), then performs each step idempotently from that row so a crash resumes or parks it. Lines are never added to a request whose status is beyond `pending`. If the old request is `submitting` or `submit_unknown`, re-route is refused until it is reconciled.
16. F4: every request status change goes through one function that performs a compare-and-set on the expected current status and writes the audit row in the same transaction. No direct `update` of `status` anywhere else; a scripted check greps for it.
17. F5: adapter calls have a hard timeout (30 seconds) shorter than the stuck threshold (10 minutes). A `not_found` answer from `findByIdempotencyKey` allows resubmission only when the adapter declares `capabilities().lookupIsAuthoritative === true`; otherwise the request stays `submit_unknown` and needs an operator. Merchize declares `false` until its documentation confirms.
18. F10: approving a review releases a request only when every line in it that needs approval is approved for the current print file; the same condition is checked inside the submission claim.
19. F11: the paid check compares captured (or authorised, per `fulfilOn`) amount with the order total minus refunds; a shortfall parks the order with reason `payment_incomplete`.
20. F14: the recovery job finds paid orders with no fulfilment state by querying orders (paged) from the last 30 days, not only those that emitted an event.
21. F15: the global pause and the per-supplier pause are checked inside the submission claim transaction, immediately before the adapter call.
22. F26: the email outbox marks a row `sending` with a claim before the send and `sent` after; a row stuck in `sending` over 15 minutes is flagged for an operator, not resent automatically.

## Not now (decided by Claude)

- F25 secret manager, per-service credentials: revisit when a host is chosen; for now the env file is mode 600 and documented.
- F27 link lifetime policy beyond what the T06 fix round did.
- MFA and login throttling for the Medusa admin: depends on the admin auth plugin choice; listed in the launch checklist.
- Off-site encrypted backups, alerting destinations, a rehearsal on a real Ubuntu VM: need the owner's server; listed in the launch checklist as required before the first paid order.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS` (run `bash scripts/prod-local.sh > logs/prod-local.log 2>&1` first; it must end with `SMOKE: PASS`, then bring it down).
- The launch checklist generator also lists the four "Not now" items above that need the owner.
- Write `docs/tasks/T08-fixes-report.md` with DONE or NOT DONE per numbered item and the covering test or check.
