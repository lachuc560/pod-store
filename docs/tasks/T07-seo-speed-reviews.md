# T07: SEO, speed, reviews, analytics

Depends on T06.

## Items

1. Sitemaps: an index at `/sitemap.xml` with child sitemaps for products, categories, topics and static pages, each under 10,000 URLs, generated from the database with last-modified dates; `robots.txt` disallowing cart, checkout, account, search, API and filtered URLs.
2. Structured data: `Product` with offers (and `AggregateRating` only when real reviews exist), `BreadcrumbList`, `Organization` and `WebSite` with search action. A test validates the JSON-LD on a product, a listing and the home page against the required properties.
3. Reviews module: review (order line, rating, title, body, photos, verified flag, status), submitted only through a signed link sent after delivery; moderation queue in admin; product page shows the breakdown, "mentioned in reviews" topics computed from approved review text against a keyword map in `data/review-topics.json`, and paginated reviews. With no reviews the section invites nothing and shows nothing fake. No seeded reviews outside test fixtures.
4. Real counters: a small events table records product views and add-to-carts; the product page shows "in N carts" only when N is at least the threshold in `data/site.json` and comes from the last 24 hours of real events. Bots and repeat events from one session are excluded.
5. Speed budget enforced by a script using Lighthouse in CI mode on home, a listing and a product page with mobile throttling: performance at least 85, LCP at most 2.5 s, CLS at most 0.1, total client JavaScript at most 180 KB gzip on the product page. Image component serves AVIF or WebP at correct sizes with lazy loading below the fold and priority on the LCP image. Fix what fails; do not lower the numbers.
6. Caching: product and listing pages use Next.js caching with tag-based revalidation triggered by backend product events.
7. Analytics: a first-party event endpoint on the backend (page view, search, view item, add to cart, begin checkout, purchase) with a consent banner that defaults to essential only; a server-side forwarder interface with no destinations enabled. No third-party script tags.
8. Accessibility: axe checks in the Playwright suite on home, listing, product, cart, checkout with zero serious or critical violations; full keyboard pass of the buy flow as a test.
9. Static pages from Markdown in `data/pages/`: about, shipping, returns, privacy, terms, contact; each marked `DRAFT: needs owner review` at the top of the source file, with a visible notice only in development.

## Acceptance

- `bash scripts/gate.sh` prints `GATE: PASS`, including the Lighthouse and axe stages, with the measured numbers copied into the report.

Write `docs/tasks/T07-report.md`.

## Contract checked by the gate

- `scripts/lighthouse.sh` (executable, written by you): builds the storefront in production mode, serves it on port 58100 against the running backend, runs Lighthouse with mobile throttling on home, `/shop/mug` and one product page, stops the server, and writes `logs/lighthouse/summary.json` as `[{"page": "...", "performance": <0-100>, "lcp_ms": <n>, "cls": <n>}]` from the real Lighthouse JSON, which it also keeps in `logs/lighthouse/`. The gate runs the script and reads the summary. Never write the summary by hand.
- `/sitemap.xml` is a `<sitemapindex>`; `/robots.txt` has `Disallow: /checkout`; the product page HTML contains `"@type":"Product"` and no `AggregateRating` while there are no reviews.
- `/about`, `/shipping`, `/returns`, `/privacy`, `/terms`, `/contact` return 200. No script tag on the home page loads from another host.
- The checkout tax line reads "Estimated tax" for shoppers; the word "placeholder" and the `manual-test` wording appear only when `NODE_ENV` is not production.
