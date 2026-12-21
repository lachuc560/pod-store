import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261204010200 extends Migration {
  override async up(): Promise<void> {
    // 1. Normalized review-to-topic table for DB-side topic filtering before paging (Item 14 / N07)
    this.addSql(`
      create table if not exists "pod_review_topic" (
        "id" text not null,
        "review_id" text not null,
        "topic" text not null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null,
        constraint "pod_review_topic_pkey" primary key ("id")
      );
    `)
    this.addSql(
      `create unique index if not exists "IDX_pod_review_topic_unique" on "pod_review_topic" ("review_id", "topic") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_review_topic_topic_review" on "pod_review_topic" ("topic", "review_id") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_review_topic_review_id" on "pod_review_topic" ("review_id") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_review_topic_deleted_at" on "pod_review_topic" ("deleted_at") where deleted_at is null;`
    )

    // 2. Store product_type and template_name on pod_review_aggregate for SQL GROUP BY summaries (Item 15 / N08)
    this.addSql(
      `alter table if exists "pod_review_aggregate" add column if not exists "product_type" text null;`
    )
    this.addSql(
      `alter table if exists "pod_review_aggregate" add column if not exists "template_name" text null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_review_agg_product_type" on "pod_review_aggregate" ("product_type") where deleted_at is null;`
    )

    // Backfill product_type and template_name on existing aggregate rows when link tables exist
    this.addSql(`
      do $$
      begin
        if to_regclass('public.product_product_pod_pod_template') is not null
           and to_regclass('public.pod_template') is not null then
          update "pod_review_aggregate" a
          set "product_type" = lower(coalesce(nullif(trim(t."product_type"), ''), 'other')),
              "template_name" = coalesce(nullif(trim(t."name"), ''), nullif(trim(t."product_type"), ''), 'Other')
          from "product_product_pod_pod_template" l
          join "pod_template" t on t."id" = l."pod_template_id" and t."deleted_at" is null
          where a."product_id" = l."product_id"
            and l."deleted_at" is null
            and a."product_id" is not null;
        end if;
      end $$;
    `)
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_pod_review_agg_product_type";`)
    this.addSql(
      `alter table if exists "pod_review_aggregate" drop column if exists "template_name";`
    )
    this.addSql(
      `alter table if exists "pod_review_aggregate" drop column if exists "product_type";`
    )
    this.addSql(`drop table if exists "pod_review_topic" cascade;`)
  }
}
