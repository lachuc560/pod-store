import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261203150100 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "pod_review" add column if not exists "provenance" text not null default 'verified_order';`
    )
    this.addSql(
      `alter table if exists "pod_review" add column if not exists "external_id" text null;`
    )
    this.addSql(
      `alter table if exists "pod_review" add column if not exists "has_photos" boolean not null default false;`
    )

    // Backfill provenance and has_photos cleanly for existing rows
    this.addSql(`
      update "pod_review"
      set "provenance" = case
        when "is_demo" = true then 'demo'
        when "order_line_id" like 'import:%' then 'imported'
        else 'verified_order'
      end;
    `)
    this.addSql(`
      update "pod_review"
      set "has_photos" = (
        case
          when jsonb_typeof("photos"->'items') = 'array' and jsonb_array_length("photos"->'items') > 0 then true
          else false
        end
      );
    `)

    // Enforce one review per order_line_id and unique (source, external_id) for imports
    this.addSql(
      `create unique index if not exists "IDX_pod_review_order_line_id_unique" on "pod_review" ("order_line_id") where deleted_at is null;`
    )
    this.addSql(
      `create unique index if not exists "IDX_pod_review_source_external_id_unique" on "pod_review" (lower("source"), "external_id") where "external_id" is not null and "source" is not null and deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_review_provenance" on "pod_review" ("provenance") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_review_rating" on "pod_review" ("rating") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_review_has_photos" on "pod_review" ("has_photos") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_review_list_created" on "pod_review" ("status", "is_demo", "created_at" desc) where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_review_product_list" on "pod_review" ("product_handle", "status", "is_demo", "created_at" desc) where deleted_at is null;`
    )

    // Aggregate rating summary table (real verified, real all, and demo kept separate)
    this.addSql(`
      create table if not exists "pod_review_aggregate" (
        "id" text not null,
        "scope_key" text not null,
        "product_id" text null,
        "product_handle" text null,
        "verified_count" integer not null default 0,
        "verified_rating_sum" integer not null default 0,
        "verified_s1" integer not null default 0,
        "verified_s2" integer not null default 0,
        "verified_s3" integer not null default 0,
        "verified_s4" integer not null default 0,
        "verified_s5" integer not null default 0,
        "real_count" integer not null default 0,
        "real_rating_sum" integer not null default 0,
        "real_s1" integer not null default 0,
        "real_s2" integer not null default 0,
        "real_s3" integer not null default 0,
        "real_s4" integer not null default 0,
        "real_s5" integer not null default 0,
        "demo_count" integer not null default 0,
        "demo_rating_sum" integer not null default 0,
        "demo_s1" integer not null default 0,
        "demo_s2" integer not null default 0,
        "demo_s3" integer not null default 0,
        "demo_s4" integer not null default 0,
        "demo_s5" integer not null default 0,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null,
        constraint "pod_review_aggregate_pkey" primary key ("id"),
        constraint "pod_review_aggregate_scope_key_unique" unique ("scope_key")
      );
    `)
    this.addSql(
      `create index if not exists "IDX_pod_review_agg_deleted_at" on "pod_review_aggregate" ("deleted_at") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_review_agg_product_id" on "pod_review_aggregate" ("product_id") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_review_agg_product_handle" on "pod_review_aggregate" ("product_handle") where deleted_at is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "pod_review_aggregate" cascade;`)
    this.addSql(`drop index if exists "IDX_pod_review_product_list";`)
    this.addSql(`drop index if exists "IDX_pod_review_list_created";`)
    this.addSql(`drop index if exists "IDX_pod_review_has_photos";`)
    this.addSql(`drop index if exists "IDX_pod_review_rating";`)
    this.addSql(`drop index if exists "IDX_pod_review_provenance";`)
    this.addSql(`drop index if exists "IDX_pod_review_source_external_id_unique";`)
    this.addSql(`drop index if exists "IDX_pod_review_order_line_id_unique";`)
    this.addSql(`alter table if exists "pod_review" drop column if exists "has_photos";`)
    this.addSql(`alter table if exists "pod_review" drop column if exists "external_id";`)
    this.addSql(`alter table if exists "pod_review" drop column if exists "provenance";`)
  }
}
