import type { MedusaContainer } from "@medusajs/framework/types"
import { createHash } from "node:crypto"
import { POD_MODULE } from "../modules/pod"
import type PodModuleService from "../modules/pod/service"

export interface IdempotentExecutionResult<T> {
  replayed: boolean
  conflict?: boolean
  statusCode: number
  body: T
}

export function hashRequestPayload(payload: unknown): string {
  const text = JSON.stringify(payload ?? null)
  return createHash("sha256").update(text, "utf8").digest("hex")
}

export function normalizeIdempotencyKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const clean = raw.trim()
  if (!clean || clean.length > 128) return null
  if (!/^[a-zA-Z0-9._:-]+$/.test(clean)) return null
  return clean
}

function isUniqueError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const e = err as { code?: string; message?: string; cause?: { code?: string } }
  if (e.code === "23505" || e.cause?.code === "23505") return true
  return typeof e.message === "string" && /unique|duplicate key/i.test(e.message)
}

/**
 * Executes an operation idempotently per `(scope, key)` using `PodIdempotencyKey`.
 * If the key was previously stored with the same requestHash, returns the exact first result.
 * If the key was previously stored with a different requestHash, returns `{ conflict: true, statusCode: 409 }`.
 */
export async function runWithIdempotency<T extends Record<string, unknown>>(
  container: Pick<MedusaContainer, "resolve">,
  params: {
    scope: string
    key: string | null
    requestHash: string
    execute: () => Promise<{ statusCode: number; body: T }>
  }
): Promise<IdempotentExecutionResult<T>> {
  if (!params.key) {
    const fresh = await params.execute()
    return { replayed: false, statusCode: fresh.statusCode, body: fresh.body }
  }

  const podService = container.resolve(POD_MODULE) as PodModuleService
  const compositeKey = `${params.scope}:${params.key}`

  const existing = await podService.listPodIdempotencyKeys(
    { composite_key: compositeKey },
    { take: 1 }
  )
  if (existing.length > 0) {
    const row = existing[0]
    if (row.request_hash !== params.requestHash) {
      return {
        replayed: true,
        conflict: true,
        statusCode: 409,
        body: {
          error: "Idempotency-Key was already used with a different request payload.",
        } as unknown as T,
      }
    }
    return {
      replayed: true,
      statusCode: row.status_code,
      body: row.response_body as unknown as T,
    }
  }

  const result = await params.execute()

  // Only cache deterministic success results (2xx) so transient 5xx can be retried
  if (result.statusCode >= 200 && result.statusCode < 300) {
    try {
      await podService.createPodIdempotencyKeys({
        scope: params.scope,
        idempotency_key: params.key,
        composite_key: compositeKey,
        request_hash: params.requestHash,
        status_code: result.statusCode,
        response_body: result.body as Record<string, unknown>,
      })
    } catch (err) {
      if (isUniqueError(err)) {
        const raced = await podService.listPodIdempotencyKeys(
          { composite_key: compositeKey },
          { take: 1 }
        )
        if (raced.length > 0) {
          return {
            replayed: true,
            statusCode: raced[0].status_code,
            body: raced[0].response_body as unknown as T,
          }
        }
      }
      throw err
    }
  }

  return {
    replayed: false,
    statusCode: result.statusCode,
    body: result.body,
  }
}
