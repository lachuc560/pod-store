# AGENTS.md: rules for any agent working in pod-store

Read `PLAN.md` once, then the task file you were given in `docs/tasks/`. Do only that task.

## How a turn works

1. Read the task file. It lists numbered items and an acceptance section.
2. Do the items in order. Do not start work that belongs to a later task.
3. Run `bash scripts/gate.sh` and fix until it prints `GATE: PASS`.
4. Write `docs/tasks/<task-id>-report.md` with one line per item: `DONE` or `NOT DONE: <reason>`, then the last 30 lines of the gate output, then anything you could not verify.
5. Print the same DONE / NOT DONE list as your final answer.

## Hard rules

- Never run a command that waits for keyboard input. Pass non-interactive flags (`--yes`, `--no-browser`, `CI=1`). If a tool insists on a prompt, write the files by hand instead.
- Never leave a server running in the foreground. Start long-running processes in the background with output to `logs/`, and stop them before you finish. Docker services may stay up.
- Do not run `git commit`, `git push`, `git reset` or `git clean`. Claude handles git.
- Do not edit `scripts/gate.sh`, `AGENTS.md` or `PLAN.md`. If the gate is wrong, say so in the report.
- Do not weaken a check to make it pass (no `|| true`, no skipped tests, no `any` casts to silence types, no `eslint-disable` without a reason on the same line).
- Never write a secret into a tracked file. Real keys live in `.env` files (git-ignored); commit `.env.example` with placeholder values. Development-only passwords for local Docker are fine in `.env.example`.
- Never report a number you did not measure, and never report `DONE` for something you did not run.
- Use the ports in `PLAN.md` section 4. Ports 8000, 9000 and 54329 are taken on this machine.
- Package manager is pnpm. Node 26. TypeScript strict everywhere.
- Pin versions: Medusa 2.23.x, Next.js 16.4.x. Read the installed package's own docs or types before using an API; do not guess from memory of older versions.

## Catalogue rules

- Original designs only. Nothing in `data/` or seed scripts may name a brand, sports team or league, band, film, game, cartoon or celebrity. `data/blocked-terms.txt` is enforced by the import tool and by the gate.
- Do not copy titles, descriptions or images from other shops. Printerval and Printblur are structural references only.
- Product titles are 70 characters or fewer. Attributes (material, occasion, recipient, interest) are structured fields, not words stuffed into the title.
- A compare-at price is only set when the data source carries one. Counters such as "viewing now", "in carts" and "sold" render only from real stored values; with no value the element is absent. No code path invents these numbers.
- Imports are idempotent: running one twice changes nothing the second time.

## UI rules (apply from the first line of CSS)

The parts of the design kit this project needs (tokens, token compiler, lints) are vendored in `vendor/ux-ui-kit`, so the project builds wherever it is moved. Do not point the build at a folder outside the repository.

- One token layer: `packages/tokens` builds CSS variables from the kit tokens plus `brand.css`. No hardcoded hex, px or timing in components. The generated file is never edited by hand.
- Mobile is the base. Wider layouts are added with `min-width`.
- Zero emoji anywhere: UI, code, comments, copy, data. Icons are lucide inline SVG with `currentColor`.
- Never ship a native `<select>`. Use a listbox or button group with full keyboard support.
- No coloured border on one side only of a card, alert or callout.
- One accent colour. Most surfaces are flat; no shadow on every box.
- Every interactive element has default, hover, focus, active and disabled states, plus loading, error and selected where they apply.
- Every data region handles loading, empty, error, filled and extreme content (long names, zero results, 1 item).
- One thing leads on each screen. Display type is at least 2.5 times body size.
- No em-dashes, no filler copy ("elevate", "seamless", "unlock"), no lorem ipsum. Copy is plain English for US shoppers.
- Product rows are 2 columns on phones and 5 from 990px.

## Storefront rules

- Server-render product, category and home pages. The client bundle carries only what is interactive.
- Images go through one image component with explicit width and height.
- URL shapes: product `/<slug>-p<id>`, category `/shop/<type>`, theme `/explore/<topic>`, search `/search?q=`. Filter combinations are query parameters and are `noindex`.
- No third-party tracking scripts in the browser until task T07.
- Personalisation data travels on the cart line as metadata: `_template` (handle@version), `_data` (answers by field id), `_config` (fingerprint of the config shown). A personalised product cannot be added to the cart without valid data.

## Lessons carried from earlier projects

- On a form element, read the id with `form.getAttribute('id')`; `form.id` can return a child input named `id`.
- Do not use `previousElementSibling` to find a mount point; give it an explicit id or data attribute.
- A sticky element needs a solid background.
- A gate that prints `SKIPPED` has not passed.

## Lessons from T01

- Every `/store/*` route in Medusa requires the `x-publishable-api-key` header. The gate reads the key from `apps/storefront/.env.local`. A health check that must work without a key belongs outside `/store`.
- Postgres for this project is on host port 55433 (55432 belongs to another project on this machine). Never stop or reconfigure containers that are not in the `podstore` compose project.
- `docs/tasks/.stage` selects which gate stages run. Agents do not edit it.
- When a gate check itself is wrong, do what T01 did: leave it, prove the behaviour another way, and report it.

## Lessons from T02 and T03 (cross-review)

- Identity is never built from a truncated or display value. Handles and SKUs come from stable slugs, and the validator proves uniqueness before any write.
- Never invent a default for missing business data (a ship-from country, a price of 0, today's date). Missing means absent, and the product is not sellable.
- One function decides which supplier serves a variant for a destination. Do not re-implement the choice in a route or a script.
- No list call with a fixed `take` and no unbatched graph query. Page or batch everything.
- Publish last: create as draft, attach links, validate, then publish. Rebuild-then-swap for indexes; never clear the live one first.
- No secret or key default in source, including development ones. Missing configuration fails fast.
- Public error responses never include upstream error text.
- A statement the shop makes to customers (delivery dates, guarantees, payment methods) lives in `data/site.json` and is marked `"placeholder": true` until the owner confirms it.

## Lessons from T04, T05 and T06 (cross-review)

- Store what you validated. Never validate a normalised copy and persist the raw input.
- A call that changes something outside our database (supplier, payment, email) is claimed in the database first with a compare-and-set, carries an idempotency key, and has an explicit "unknown outcome" state. A timeout is never treated as "not sent".
- A flag that should stop something is a state the workflow checks, not a label on a screen.
- Simulations never look real: a dry-run or test provider must refuse real orders in production and must never email a shopper.
- Private files: keys match an allow-list pattern, paths are resolved and contained, links are signed and expire.
- A print file is checked after it is written (exists, right size, right format) and must contain everything the supplier prints, not only the personalised layer.
- Sample values are placeholders in the interface, never pre-filled answers.

## Lesson from the Opus pass (05/12)

- Never add `loading.tsx` above a route that calls `notFound()` or `redirect()` (product pages, `/shop/[type]`). Streaming starts before the page runs, so a 404 or 308 becomes a 200 soft 404. The gate checks `/no-such-product-xyz` 404, `/shop/nonsense-type` 404 and `/shop/ornaments` 308.
- Order tracking by number and email: a typed email must match even when the browser holds an order token.
- Compression belongs to Caddy (`encode { gzip 9 }`); the storefront runs with `NEXT_COMPRESS=0` in production and in `scripts/lighthouse.sh`, which measures through a Caddy container. Next's own gzip compressed each streamed HTML piece separately and doubled documents.
- LCP budgets are tight once an image is the LCP element: anything added to the first phone screen or to the product page's client JS needs a Lighthouse run before it is called done. `scripts/lighthouse.sh` keeps the median of three runs per page; a budget that passes only on a lucky run is not passing.
- Measure what production serves. `scripts/lighthouse.sh` runs Caddy with `tls internal` and `protocols h1 h2`, the same as `infra/Caddyfile`. Over plain HTTP/1.1 Lighthouse opened a new connection for the 122 KB framework chunk and listing LCP sat at about 2530 ms, a cost no production browser pays. Do not change the protocol, compression or budget to make a run pass; change the page.
- Below-fold product blocks use `content-visibility: auto` with an intrinsic size, so Chrome stops fetching lazy images 3000 px down before LCP. The same trick on home made it slower (an extra layout pass); measure before copying it to another page.

## Lessons from T09 to T12 (cross-review)

- Authorisation is by owner id, never by a value the requester typed (an email, an order number). A fact anyone can know proves nothing about who is asking.
- A token that grants a right is delivered to the owner (their inbox or their signed-in session), never returned to whoever asked for it.
- "Verified" on anything shown to shoppers means our own database proves it. Imported or sample content carries its own label.
- A header the client can set (`X-Forwarded-For`, `X-Forwarded-Host`) is trusted only from a known proxy address. Limits and counters live in Redis, not in process memory.
- Every state-changing storefront `/api` route goes through the shared origin and content-type guard.
- An upload belongs to one purpose and one owner; it is attached by id after both are checked, never by URL shape.
- No fallback from a "real" field to a general field. Missing means absent.
- Booleans from request bodies are compared with `=== true`.
- Deleting while paging: always re-read the first page; never advance `skip` after a delete.
- Two sticky elements must be designed together. The site header is not sticky. Measure header height at 390px and report it.
- Before a full-page screenshot, scroll to the bottom and back so lazy images load. Look at your own screenshots before reporting DONE.

## Skills to load for storefront and UI work

Your skill list is longer than your context budget, so most design skills are not shown to you, but they are installed and load by name. Load them yourself; do not wait for them to appear in the list.

- Before the first line of UI code in a task, load by name: `design-doctrine`, then `design-screen` (whole page) or `design-component` (one component), and `od-craft` (data states, forms).
- While building: `web-design-guidelines` (layout, typography, motion, accessibility rules), `ux-writing` (all shopper-facing copy), `frontend-design` (visual direction; one accent, our tokens).
- Before reporting DONE on a UI task: `a11y-audit` on each new page, `performance` when a page's Lighthouse number moved, `design-qa` as the last pass, and `webapp-testing` for the Playwright checks.
- For SEO items: `seo-technical`, `seo-schema`, `seo-ecommerce`.
- If a skill fails to load by name, read its file directly: `~/.agents/skills/<name>/SKILL.md`. Say in the report which skills you loaded.
- A skill never overrides this file, the task file or the gate. Where a skill and this file disagree, this file wins.

## Lessons from 15/12
- Customer text uses US spelling (personalized, color, gray, canceled). Identifiers, ids and metadata keys keep their old names. The gate reads the rendered pages.
- A payment button is not a payment. Any change to checkout, capture, refund or webhooks must pass `scripts/test-payments.sh`, which the gate runs.
- A provider method that cannot do its job throws. It never returns success for a capture, refund or cancel that did not happen.
- A script that changes catalog data refreshes the storefront cache (`revalidateStorefrontTags`), or shoppers keep seeing old prices.
- Email links are built with `resolveStoreUrl()`, and every email uses `lib/emails/layout.ts`.
- A test must call the function that production calls. Delete replaced code together with its test.
- Medusa writes its capture and refund rows before it calls the provider. Never read such a row as "money moved": check `payment.captured_at` and `refund.status = 'succeeded'`.
- "Nothing was charged" is only said when the provider clearly refused. An unclear answer says the shopper will not be charged twice, and the code must make that true.
- Production runs two processes (server, worker). Anything that must happen once uses the database or `Modules.LOCKING` (Redis), never a variable in memory. `scripts/test-payments.sh` runs both processes.

## Lessons from 16/12
- The stage is a square product photo. The print file is only the product face inside it: `resolvePrintSpec()` gives the rectangle and the paper size for the ordered size. Never print the stage.
- A published personalized design needs `stage.print_box`, the product face measured on its own photo. Draw it with `pnpm catalog:print-guide` and look at the picture before saving it.
- A design whose picture changes with an answer (flowers, hearts) needs one print file per answer: `print_art: {"mug@3": ...}`.
- Checking that a file exists and has the right pixel size proves nothing about what is on it. `print-placement.spec.ts` checks where the ink lands.
- No line reaches a supplier without a print file, and that includes designs nobody can personalize.
