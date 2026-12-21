# T03 fixes (from Claude's look at the rendered pages)

Do these after `T02-fixes.md`. Report in `docs/tasks/T03-fixes-report.md`.

1. Every promise in `data/site.json` that the owner has not confirmed (ship-from wording, "30-day reprint or refund", holiday order-by date, payment methods listed in the footer) gets `"placeholder": true` beside it. List only payment marks for providers this project integrates: Visa, Mastercard, American Express, PayPal. Remove Discover and Apple Pay.
2. Product rows on phones show an even number of cards (6 on the home rows), never a lone card on the last line. From 990px they stay 5 per row.
3. The top trust strip on phones shows one statement at a time in full (rotate or stack), never a cut-off sentence.
4. Remove the stray line "Shopping POD Store in United States (USD)" above the footer; the region is already in the top strip.
5. Newsletter sign-ups are stored by the backend: a `newsletter_subscriber` model in the `pod` module (email unique, consent time, source), a store route with validation, and the storefront form posts to it. Delete the JSON file store. Signing up twice with one email succeeds without creating a second row and without revealing that the email existed.
6. The storefront adapts to the changed product and search responses from `T02-fixes.md` (variant `available`, `ship_from` as a list, `has_more`). A card shows "Ships from" only when the value exists.
7. Add the lesson to your report if any gate check was hard to satisfy, with the reason.
