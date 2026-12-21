export const DEFAULT_BATCH_SIZE = 200

export function chunkArray<T>(items: T[], size = DEFAULT_BATCH_SIZE): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

export async function listAllPaged<T>(
  fetchPage: (skip: number, take: number) => Promise<T[]>,
  batchSize = DEFAULT_BATCH_SIZE
): Promise<T[]> {
  const out: T[] = []
  let skip = 0
  while (true) {
    const batch = await fetchPage(skip, batchSize)
    out.push(...batch)
    if (batch.length < batchSize) break
    skip += batchSize
  }
  return out
}

export interface QueryGraphLike {
  graph(config: {
    entity: string
    fields: string[]
    filters?: Record<string, unknown>
    pagination?: { skip?: number; take?: number }
  }): Promise<{ data: unknown[] }>
}

export async function graphAllPaged<T>(
  query: QueryGraphLike,
  entity: string,
  fields: string[],
  filters?: Record<string, unknown>,
  batchSize = DEFAULT_BATCH_SIZE
): Promise<T[]> {
  const out: T[] = []
  let skip = 0
  while (true) {
    const { data } = await query.graph({
      entity,
      fields,
      ...(filters ? { filters } : {}),
      pagination: { skip, take: batchSize },
    })
    const batch = data as T[]
    out.push(...batch)
    if (batch.length < batchSize) break
    skip += batchSize
  }
  return out
}

export async function graphByIdsBatched<T>(
  query: QueryGraphLike,
  entity: string,
  fields: string[],
  idField: string,
  ids: string[],
  batchSize = DEFAULT_BATCH_SIZE
): Promise<T[]> {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return []
  const out: T[] = []
  for (const chunk of chunkArray(unique, batchSize)) {
    const rows = await graphAllPaged<T>(
      query,
      entity,
      fields,
      { [idField]: chunk },
      batchSize
    )
    out.push(...rows)
  }
  return out
}
