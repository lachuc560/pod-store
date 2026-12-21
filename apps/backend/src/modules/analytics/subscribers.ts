import { likePattern, sqlRows, type AdminSql } from "../../lib/admin-request"

export type SubscriberStatus = "subscribed" | "unsubscribed" | "all"

export function parseSubscriberStatus(value: unknown, fallback: SubscriberStatus): SubscriberStatus {
  return value === "subscribed" || value === "unsubscribed" || value === "all" ? value : fallback
}

export interface SubscriberRow {
  id: string
  email: string
  source: string
  consented_at: string
  unsubscribed_at: string | null
}

/**
 * `unsubscribed_at` is read through to_jsonb so this keeps working on a database where the
 * column does not exist yet (everyone then counts as subscribed).
 */
const SUBSCRIBERS = `select s."id", s."email", s."source", s."consented_at",
    (to_jsonb(s) ->> 'unsubscribed_at')::timestamptz as unsubscribed_at
  from "newsletter_subscriber" s where s."deleted_at" is null`

const STATUS_SQL: Record<SubscriberStatus, string> = {
  all: "true",
  subscribed: "unsubscribed_at is null",
  unsubscribed: "unsubscribed_at is not null",
}

export async function listSubscribers(
  db: AdminSql,
  filter: { status: SubscriberStatus; search: string; limit: number; offset: number }
) {
  const search = filter.search ? "and email ilike ?" : ""
  const params = filter.search ? [likePattern(filter.search)] : []
  const [countRows, subscribers] = await Promise.all([
    sqlRows<Record<string, string>>(
      db,
      `select count(*) as "all", count(*) filter (where ${STATUS_SQL.subscribed}) as subscribed,
              count(*) filter (where ${STATUS_SQL.unsubscribed}) as unsubscribed,
              count(*) filter (where consented_at > now() - interval '30 days') as last_30_days
       from (${SUBSCRIBERS}) x where true ${search}`,
      params
    ),
    sqlRows<SubscriberRow>(
      db,
      `select * from (${SUBSCRIBERS}) x where ${STATUS_SQL[filter.status]} ${search}
       order by consented_at desc, id desc limit ? offset ?`,
      [...params, filter.limit, filter.offset]
    ),
  ])
  const c = countRows[0] || {}
  const counts = {
    all: Number(c.all ?? 0),
    subscribed: Number(c.subscribed ?? 0),
    unsubscribed: Number(c.unsubscribed ?? 0),
    last_30_days: Number(c.last_30_days ?? 0),
  }
  return { counts, total: counts[filter.status], subscribers }
}
