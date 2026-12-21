# T17 Report: Five Narrow Recovery-Hardening Fixes

## Item Status

1. Item 1 (N23a): DONE
2. Item 2 (N23b): DONE
3. Item 3 (N24): DONE
4. Item 4 (N25): DONE
5. Item 5 (`runSinglePostOrderTask` persisted status): DONE

---

## Changed Lines & Evidence by Item

### 1. N23a — `findExistingOrderIdForCart()` never swallows DB errors

- Removed error-swallowing `try/catch` blocks around `order_cart` and `post_order_task` queries in `apps/backend/src/lib/post-order-tasks.ts` (lines 124–199). Returns the order id when found, `null` only when queries succeed and find nothing, and throws otherwise.
- Every caller in `apps/backend/src/api/store/pod/checkout/complete/route.ts` catches throws from `findExistingOrderIdForCart()` and returns HTTP 403 (`GENERIC_ORDER_ACCESS_DENIED`) with no order data and no access token.
- Verified with real Postgres test in `apps/backend/src/lib/__tests__/t17-recovery-hardening.spec.ts` (failed before fix — resolved `null` on simulated query error; passes after fix).

Quoted changed lines (`apps/backend/src/lib/post-order-tasks.ts:124-199`):
```ts
export async function findExistingOrderIdForCart(
  container: Pick<MedusaContainer, "resolve">,
  cartId: string
): Promise<string | null> {
  if (!cartId) return null

  const pg = resolvePgConnectionOptional(container)
  if (pg) {
    const linked = await pg.raw(
      `select "order_id"
       from "order_cart"
       where "cart_id" = ? and "deleted_at" is null
       order by "created_at" asc
       limit 1`,
      [cartId]
    )
    const linkedOrderId = linked.rows?.[0]?.order_id
    if (typeof linkedOrderId === "string" && linkedOrderId.trim()) {
      return linkedOrderId.trim()
    }

    const fromTask = await pg.raw(
      `select "order_id"
       from "post_order_task"
       where "cart_id" = ? and "deleted_at" is null
       order by "created_at" asc
       limit 1`,
      [cartId]
    )
    const taskOrderId = fromTask.rows?.[0]?.order_id
    if (typeof taskOrderId === "string" && taskOrderId.trim()) {
      return taskOrderId.trim()
    }

    return null
  }
  ...
  if (!queried) {
    throw new Error(
      "Unable to look up existing order for cart: no database connection or query service available."
    )
  }

  return null
}
```

### 2. N23b — Server-only `_checkout_secret_hash`, `/store/carts*` protection, and legacy guest cart refresh

- Added server-only cart creation route `apps/backend/src/api/store/pod/carts/route.ts` (`POST /store/pod/carts`), which generates `checkout_secret` and writes `_checkout_secret_hash` server-side via `createCartWorkflow`. Updated `apps/storefront/src/lib/cart-server.ts` (`createMedusaCart`) and the two Playwright e2e helpers (`apps/storefront/e2e/checkout-orders.spec.ts`, `apps/storefront/e2e/t11-product-reviews-support.spec.ts`) to use `POST /store/pod/carts`.
- Added `rejectUnderscoreCartMetadata` middleware and wired `[enforceBffAuthForStorePod, rejectUnderscoreCartMetadata, cartRateLimit]` onto `/store/carts*` in `apps/backend/src/api/middlewares.ts` (lines 187–226, 457–460). Rejects setting, changing, deleting (`""`), or null-wiping underscore-prefixed cart metadata keys on every `/store/carts*` route regardless of environment or BFF auth, and enforces `X-BFF-Auth` in production.
- Updated `verifyCartCompletionOwnership` (`apps/backend/src/lib/cart-checkout-secret.ts:10-12, 221-231`) and `apps/backend/src/api/store/pod/checkout/complete/route.ts:102-109` so pre-T16 legacy guest carts lacking `_checkout_secret_hash` are refused with HTTP 409 (`code: "CART_REFRESH_REQUIRED"`) and a message asking to refresh the cart.
- Added `recreateCartWithSameLines` in `apps/storefront/src/lib/cart-server.ts`, `POST /api/cart/refresh` (`apps/storefront/src/app/api/cart/refresh/route.ts` with `CART_REFRESH_SCHEMA` in `apps/storefront/src/lib/api-schemas.ts`), and automatic recreation + cookie replacement in `apps/storefront/src/app/api/checkout/complete/route.ts` and `apps/storefront/src/app/checkout/CheckoutClient.tsx`.
- Verified live against running Medusa backend + real Postgres: `POST /store/carts`, `POST /store/carts/:id` (set/delete/underscore/null), adding a line, editing a line, updating contact & address, choosing shipping, applying promotion (`WELCOME10`), and starting a payment session all leave `_checkout_secret_hash` untouched; legacy guest cart returns HTTP 409 `CART_REFRESH_REQUIRED`; storefront unit test `apps/storefront/src/lib/__tests__/t17-cart-refresh.test.ts` proves storefront creates a new cart with the same lines and updates `pod_cart_id`.

Quoted changed lines (`apps/backend/src/api/middlewares.ts:187-226, 457-460`):
```ts
export function rejectUnderscoreCartMetadata(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const candidates: unknown[] = [
    req.body,
    (req as MedusaRequest & { validatedBody?: unknown }).validatedBody,
  ]

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      continue
    }
    const obj = candidate as Record<string, unknown>
    if (!Object.prototype.hasOwnProperty.call(obj, "metadata")) {
      continue
    }
    const meta = obj.metadata
    if (meta === null) {
      res.status(400).json({
        error: "Server-managed cart metadata keys cannot be cleared.",
      })
      return
    }
    if (typeof meta === "object" && !Array.isArray(meta)) {
      const hasUnderscoreKey = Object.keys(meta as Record<string, unknown>).some((k) =>
        k.startsWith("_")
      )
      if (hasUnderscoreKey) {
        res.status(400).json({
          error: "Server-managed cart metadata keys cannot be modified.",
        })
        return
      }
    }
  }

  next()
}
```
```ts
    {
      matcher: "/store/carts*",
      middlewares: [enforceBffAuthForStorePod, rejectUnderscoreCartMetadata, cartRateLimit],
    },
```

Quoted changed lines (`apps/backend/src/lib/cart-checkout-secret.ts:10-12, 221-231`):
```ts
export const CART_REFRESH_REQUIRED_CODE = "CART_REFRESH_REQUIRED"
export const CART_REFRESH_REQUIRED_ERROR =
  "Your cart session needs to be refreshed before checkout. Please refresh your cart to continue."
```
```ts
  if (!cart.checkout_secret_hash) {
    if (!input.signedInCustomerId) {
      return {
        ok: false,
        statusCode: 409,
        code: CART_REFRESH_REQUIRED_CODE,
        error: CART_REFRESH_REQUIRED_ERROR,
      }
    }
    return { ok: false, statusCode: 403, error: GENERIC_ORDER_ACCESS_DENIED }
  }
```

### 3. N24 — Reconciliation job registration proof, container tick verification, and `docs/DEPLOY.md` job table

- Added Medusa `JobLoader` + `WorkflowManager` + `WorkflowScheduler` registration test and deleted-task restoration test in `apps/backend/src/lib/__tests__/t17-recovery-hardening.spec.ts` proving `job-reconcile-post-order-tasks` is registered with schedule `*/5 * * * *`.
- Verified live in the `podstore` compose environment: booted the real Medusa container via `medusa exec`, loaded `apps/backend/src/jobs` via `JobLoader`, confirmed `WorkflowManager.getWorkflow("job-reconcile-post-order-tasks")` has cron `*/5 * * * *` (and observed `bull:medusa-workflows-jobs:repeat:schedule_job-reconcile-post-order-tasks` in Redis after backend startup), deleted all `post_order_task` rows for a freshly created order (`order_01M8Z8YE9WZD941Q05SNWE63BM`), invoked `WorkflowEngine.run("job-reconcile-post-order-tasks")` through the Medusa container, and confirmed all 3 rows (`bind_uploads`, `load_confirmation`, `send_confirmation_email`) were restored to `done` in one tick.
- Added section `## 8c. Scheduled Background Jobs (backend-worker)` with name, cron schedule, and purpose for all 9 jobs to `docs/DEPLOY.md` (lines 245–259).

Quoted changed lines (`docs/DEPLOY.md:245-259`):
```markdown
## 8c. Scheduled Background Jobs (`backend-worker`)

All scheduled jobs live in `apps/backend/src/jobs/` and are executed by the `backend-worker` container (`MEDUSA_WORKER_MODE=worker`) via Medusa's `JobLoader` and workflow scheduler:

| Job name | Schedule (cron) | Purpose |
| --- | --- | --- |
| `retry-post-order-tasks` | `*/1 * * * *` | Retries pending or lease-expired `post_order_task` rows (upload binding, order confirmation email, confirmation load) with atomic claims, 60-second lease heartbeats, 4-minute execution abort, and a 10-attempt limit. |
| `process-email-outbox` | `*/1 * * * *` | Dispatches queued transactional emails (including post-delivery review invitations) from the email outbox with retry backoff. |
| `reconcile-post-order-tasks` | `*/5 * * * *` | Finds non-draft orders created in the last 48 hours missing any expected `post_order_task` rows, creates the missing rows idempotently, and runs them to completion. |
| `recover-fulfilment` | `*/5 * * * *` | Recovers captured orders lacking supplier fulfilment requests or stuck in unknown submission states without duplicating supplier transmissions. |
| `sync-fulfilment-status` | `*/5 * * * *` | Polls active supplier fulfilment requests for production/shipping updates and sends tracking emails once shipped. |
| `reconcile-search-index` | `*/15 * * * *` | Reconciles the Meilisearch product index against PostgreSQL to repair missing, stale, or orphaned entries. |
| `cleanup-abandoned-uploads` | `0 * * * *` | Claims and removes abandoned unattached customer photo uploads past their retention window, with stale-claim recovery and attachment protection. |
| `refresh-product-badges` | `0 * * * *` | Recomputes product badges and refreshes the search index hourly. |
| `reconcile-orphan-uploads` | `0 3 * * 0` | Weekly sweep reconciling orphaned upload files in object/local storage against database records. |
```

### 4. N25 — Atomic `attempts` increment in `claimPostOrderTask`, 60s heartbeat + 5-min lease + 4-min abort, fresh DB `now()` per claim

- Updated `claimPostOrderTask` (`apps/backend/src/lib/post-order-tasks.ts:287-408`) to increment `"attempts" = "attempts" + 1` in the same `UPDATE` statement that claims, and to use Postgres `now()` directly per claim (`"claimed_at" = now()`, `"claimed_at" < now() - (? * interval '1 millisecond')`) unless an explicit test clock `options.now` is passed.
- Added `POST_ORDER_TASK_HEARTBEAT_MS = 60 * 1000` (60s), `POST_ORDER_TASK_TIMEOUT_MS = 4 * 60 * 1000` (4m), `POST_ORDER_TASK_LEASE_MS = 5 * 60 * 1000` (5m), and `renewPostOrderTaskLease` (`apps/backend/src/lib/post-order-tasks.ts:414-445`).
- Updated `runSinglePostOrderTask` (`apps/backend/src/lib/post-order-tasks.ts:705-765`) to renew the lease every 60s while running and abort handlers running longer than 4 minutes (`AbortController` + timer race) before the 5-minute lease expires.
- Removed batch-captured `now` from `retryPendingPostOrderTasks` and `reconcileMissingPostOrderTasks` so every claim in a batch obtains a fresh database `now()`.
- Verified with real Postgres tests in `apps/backend/src/lib/__tests__/t17-recovery-hardening.spec.ts` (all 3 tests failed before fix and pass after fix).

Quoted changed lines (`apps/backend/src/lib/post-order-tasks.ts:30-32, 323-339, 414-432, 719-750`):
```ts
export const POST_ORDER_TASK_LEASE_MS = 5 * 60 * 1000 // 5 minutes
export const POST_ORDER_TASK_HEARTBEAT_MS = 60 * 1000 // 60 seconds
export const POST_ORDER_TASK_TIMEOUT_MS = 4 * 60 * 1000 // 4 minutes
```
```sql
update "post_order_task"
set "status" = 'running',
    "attempts" = "attempts" + 1,
    "claimed_at" = now(),
    "claim_token" = ?,
    "updated_at" = now()
where "id" = ?
  and "deleted_at" is null
  and "status" <> 'done'
  and "attempts" < ?
  and (
    "status" = 'pending'
    or ("status" = 'running' and ("claimed_at" is null or "claimed_at" < now() - (? * interval '1 millisecond')))
  )
returning id, order_id, cart_id, task, status, attempts, payload, last_error, completed_at, claimed_at, claim_token
```
```ts
export async function renewPostOrderTaskLease(
  container: Pick<MedusaContainer, "resolve">,
  input: { id: string; claimToken: string }
): Promise<boolean> {
  const pg = resolvePgConnectionOptional(container)
  if (pg) {
    const res = await pg.raw(
      `update "post_order_task"
       set "claimed_at" = now(),
           "updated_at" = now()
       where "id" = ?
         and "deleted_at" is null
         and "status" = 'running'
         and "claim_token" = ?
       returning "id"`,
      [input.id, input.claimToken]
    )
    return Boolean(res.rows && res.rows.length > 0)
  }
```
```ts
      if (heartbeatMs > 0) {
        heartbeatTimer = setInterval(() => {
          void renewPostOrderTaskLease(container, { id: claimedRow.id, claimToken })
            .then((renewed) => {
              if (!renewed && !settled) {
                const lostErr = new Error(
                  `Post-order task ${claimedRow.task} aborted: lease was lost.`
                )
                controller.abort(lostErr)
                settleReject(lostErr)
              }
            })
            .catch((hbErr) => {
              options?.logger?.warn?.(
                `[post-order-task] lease heartbeat failed order_id=${claimedRow.order_id} task=${claimedRow.task}: ${toSafeErrorMessage(hbErr)}`
              )
            })
        }, heartbeatMs)
        heartbeatTimer.unref?.()
      }

      if (timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          if (settled) return
          const timeoutErr = new Error(
            `Post-order task ${claimedRow.task} timed out after ${timeoutMs}ms and was aborted.`
          )
          controller.abort(timeoutErr)
          settleReject(timeoutErr)
        }, timeoutMs)
        timeoutTimer.unref?.()
      }
```

### 5. `runSinglePostOrderTask` reports actual persisted status

- Updated both the completion and failure paths of `runSinglePostOrderTask` (`apps/backend/src/lib/post-order-tasks.ts:775-875`) to check the boolean result of `finishClaimedPostOrderTask`.
- Whenever `finishClaimedPostOrderTask` returns `false` (claim superseded) or throws, `runSinglePostOrderTask` re-reads the row via `readPostOrderTaskRow` and returns the actual persisted status (or `"running"` with `ok: false` if the re-read also fails), never an assumed `"done"`.
- Verified with real Postgres tests in `apps/backend/src/lib/__tests__/t17-recovery-hardening.spec.ts` covering both conditional-update-false and thrown DB error (failed before fix, pass after fix).

Quoted changed lines (`apps/backend/src/lib/post-order-tasks.ts:775-826`):
```ts
    let persisted = false
    let finishErrMsg: string | null = null
    try {
      persisted = await finishClaimedPostOrderTask(container, {
        id: claimedRow.id,
        claimToken,
        status: "done",
        attempts: currentAttempts,
        last_error: null,
        completed_at: new Date(),
      })
    } catch (updateErr) {
      finishErrMsg = toSafeErrorMessage(updateErr)
      options?.logger?.error?.(
        `[post-order-task] failed to mark task done order_id=${claimedRow.order_id} task=${claimedRow.task}: ${finishErrMsg}`
      )
    }

    if (persisted) {
      return { ok: true, status: "done", attempts: currentAttempts, confirmation }
    }

    // Conditional update did not apply or threw: re-read actual persisted row; never assume "done"
    try {
      const actual = await readPostOrderTaskRow(container, claimedRow.id)
      if (actual) {
        const isDone = actual.status === "done"
        return {
          ok: isDone,
          status: actual.status,
          attempts: actual.attempts,
          ...(isDone ? { confirmation } : {}),
          ...(finishErrMsg
            ? { error: finishErrMsg }
            : !isDone
              ? { error: "Task completion update did not apply because the claim was superseded." }
              : {}),
        }
      }
    } catch (readErr) {
      options?.logger?.error?.(
        `[post-order-task] failed to re-read task after finish failure order_id=${claimedRow.order_id} task=${claimedRow.task}: ${toSafeErrorMessage(readErr)}`
      )
    }

    return {
      ok: false,
      status: "running",
      attempts: currentAttempts,
      error:
        finishErrMsg || "Task completion update did not apply and current row state could not be read.",
    }
```

---

## Gate Output (Last 30 Lines)

```text
PASS  kit native select lint
PASS  storefront e2e
PASS  T03 screenshots saved
PASS  personalizer tests
PASS  T04 screenshots saved
PASS  order email written to logs/mail
PASS  manual-test payment provider present
PASS  no payment keys in source
PASS  fulfilment payloads written
PASS  merchize mapping file present
PASS  print file rendered
PASS  no hardcoded supplier URL in code
PASS  sitemap index
PASS  robots.txt disallows checkout
PASS  Product JSON-LD on product page
PASS  no rating markup without reviews
PASS  no third-party scripts
INFO  lighthouse /: perf=100 lcp_ms=1255 cls=0.0
INFO  lighthouse /shop/mug: perf=100 lcp_ms=846 cls=0.0
INFO  lighthouse /wreath-ornament-pprod_01M8VT8WKGJ222P81NN6BDPA70: perf=98 lcp_ms=2344 cls=0.0
PASS  lighthouse budget
PASS  production compose file is valid
PASS  no keys in production example env
PASS  production smoke test log
PASS  structured data uses real review fields only
PASS  account orders authorised by customer id only
PASS  review import approve is strict
PASS  site header is not sticky

GATE: PASS
```

## Anything Not Verified

- None. All five items were verified with failing-before / passing-after tests against real PostgreSQL, live HTTP cart-mutation and legacy-cart verification against the running Medusa backend, live Medusa container invocation of `job-reconcile-post-order-tasks` via `JobLoader` and `WorkflowEngine`, storefront production rebuild, and a full `bash scripts/gate.sh` (`GATE: PASS`).
