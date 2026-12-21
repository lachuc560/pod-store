# T09b: demo data so the owner can see the shop "alive" while testing

The owner wants to see how ratings, review counts, badges, viewer counters and review pages look with data, on this development machine. Build a demo data set that is obviously separate from real data and can never reach a live shop. This replaces "expected 0 reviews" in T09 and T11: the rule becomes "0 non-demo reviews".

## Items

1. Every table that feeds social proof gains a boolean `is_demo` (reviews, review photos, helpful votes, storefront events, and the order-derived counters used for badges). Real writes always store `false`. Queries used by the storefront include demo rows only when `DEMO_DATA=1`.
2. `pnpm demo:seed` (script `tools/demo/seed.mjs`, development only) creates, deterministically from a fixed seed so reruns give the same result:
   - 300 to 400 reviews spread unevenly over the published products (a few products with 40 to 90, many with 5 to 25, about a fifth with none so the empty state stays visible), ratings skewed to 4 and 5 with some 3 and a few 1 and 2, dates over the last 120 days, short original review texts written from templates that mention print quality, delivery, size, colour and gifting (matching `data/review-topics.json` so "mentioned in reviews" has counts), author as first name plus last initial from a neutral name list, about 15 percent with a picture reused from the product's own images, `verified` true, status approved.
   - Helpful votes on some reviews.
   - Storefront events for the last 7 days so some products show `In N carts`, and order-line counters so some get `Bestseller` and `Popular now`.
   - No real person's name, no brand names, texts pass `data/blocked-terms.txt`.
3. `pnpm demo:clear` deletes every `is_demo` row and refreshes ratings, badges and the search index. `pnpm demo:status` prints counts of demo and non-demo rows per table.
4. After seeding, rating averages and counts, badges and the search documents are recomputed, so cards, listing sorts, product pages, the home `What customers say` block and (once T11 lands) `/reviews` all show the data.
5. Safety, each with a test:
   - The seed script refuses to run when `NODE_ENV=production` or when the database URL is not a local host.
   - Production start-up refuses to boot with `DEMO_DATA=1` and also refuses when any `is_demo` row exists (message tells the operator to run `demo:clear`). Add both to `apps/backend/src/lib/startup-config.ts` checks and to the launch checklist generator.
   - `infra/.env.prod.example` and the production compose file set `DEMO_DATA=0`; `scripts/prod-local.sh` keeps `DEMO_DATA=0` so its smoke test proves a clean shop, and adds a check that no rating markup appears.
   - Structured data (`AggregateRating`, `Review`) is never emitted from demo rows, even in development, so nothing fake can be indexed by a crawler.
6. In development with `DEMO_DATA=1` a small fixed pill `Demo data` shows in the footer strip, so screenshots are never mistaken for real results. It is absent otherwise.
7. Set `DEMO_DATA=1` in the development env files, run `pnpm demo:seed`, and save screenshots of home, `/shop/mug`, and one product page with many reviews at 390px and 1280px to `docs/screens/T09b/`.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS`.
- `pnpm demo:status` output is in the report: demo counts above zero, non-demo reviews 0.
- `pnpm demo:clear` followed by `pnpm demo:seed` gives the same counts (run it once to prove it, leave the data seeded at the end).

Write `docs/tasks/T09b-report.md`.
