/**
 * Provisions scoped Meilisearch API keys (one search-only key for queries and a separate
 * indexing key for writes/reindexing) using MEILI_HOST and MEILI_MASTER_KEY.
 *
 * Usage:
 *   MEILI_HOST=http://meilisearch:7700 MEILI_MASTER_KEY=... node scripts/meili-provision-keys.mjs
 *   (or via ts-node / medusa exec)
 *
 * Outputs shell-safe lines:
 *   MEILI_SEARCH_KEY=...
 *   MEILI_INDEX_KEY=...
 */

export interface MeiliKeyRecord {
  uid: string
  name: string | null
  description: string | null
  key: string
  actions: string[]
  indexes: string[]
  expiresAt: string | null
}

const SEARCH_KEY_NAME = "podstore-search-only"
const INDEX_KEY_NAME = "podstore-index-writer"

async function fetchJson<T>(url: string, masterKey: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${masterKey}`,
      ...(init.headers as Record<string, string> | undefined),
    },
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`Meilisearch ${init.method || "GET"} ${url} failed (${res.status}): ${body}`)
  }
  return (await res.json()) as T
}

export async function ensureScopedMeiliKeys(
  hostRaw: string,
  masterKey: string
): Promise<{ searchKey: string; indexKey: string }> {
  const host = hostRaw.replace(/\/+$/, "")
  const listed = await fetchJson<{ results: MeiliKeyRecord[] }>(`${host}/keys?limit=100`, masterKey)
  const existing = Array.isArray(listed.results) ? listed.results : []

  let searchRec = existing.find((k) => k.name === SEARCH_KEY_NAME)
  if (!searchRec) {
    searchRec = await fetchJson<MeiliKeyRecord>(`${host}/keys`, masterKey, {
      method: "POST",
      body: JSON.stringify({
        name: SEARCH_KEY_NAME,
        description: "POD Store search-only key for storefront queries",
        actions: ["search"],
        indexes: ["pod_products"],
        expiresAt: null,
      }),
    })
  }

  let indexRec = existing.find((k) => k.name === INDEX_KEY_NAME)
  if (!indexRec) {
    indexRec = await fetchJson<MeiliKeyRecord>(`${host}/keys`, masterKey, {
      method: "POST",
      body: JSON.stringify({
        name: INDEX_KEY_NAME,
        description: "POD Store indexing key for catalog sync and rebuild-swap",
        actions: [
          "documents.add",
          "documents.get",
          "documents.delete",
          "indexes.create",
          "indexes.get",
          "indexes.update",
          "indexes.delete",
          "indexes.swap",
          "tasks.get",
          "settings.get",
          "settings.update",
          "stats.get",
        ],
        indexes: ["*"],
        expiresAt: null,
      }),
    })
  }

  if (!searchRec?.key || !indexRec?.key) {
    throw new Error("Meilisearch did not return both scoped API keys.")
  }
  if (searchRec.key === indexRec.key || searchRec.key === masterKey) {
    throw new Error("Provisioned Meilisearch keys are not distinct.")
  }

  return { searchKey: searchRec.key, indexKey: indexRec.key }
}

export default async function main(): Promise<void> {
  const host = (process.env.MEILI_HOST || "http://127.0.0.1:57700").trim()
  const masterKey = (process.env.MEILI_MASTER_KEY || "").trim()
  if (!masterKey) {
    throw new Error("MEILI_MASTER_KEY is required to provision scoped Meilisearch keys.")
  }
  const { searchKey, indexKey } = await ensureScopedMeiliKeys(host, masterKey)
  process.stdout.write(`MEILI_SEARCH_KEY=${searchKey}\n`)
  process.stdout.write(`MEILI_INDEX_KEY=${indexKey}\n`)
}
