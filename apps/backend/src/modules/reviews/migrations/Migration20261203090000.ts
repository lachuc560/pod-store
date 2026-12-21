import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261203090000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "pod_review" add column if not exists "is_demo" boolean not null default false;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_is_demo" ON "pod_review" ("is_demo") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "pod_review_photo" ("id" text not null, "review_id" text not null, "product_id" text not null, "url" text not null, "is_demo" boolean not null default false, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_review_photo_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_photo_deleted_at" ON "pod_review_photo" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_photo_review_id" ON "pod_review_photo" ("review_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_photo_product_id" ON "pod_review_photo" ("product_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_photo_is_demo" ON "pod_review_photo" ("is_demo") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "pod_review_helpful_vote" ("id" text not null, "review_id" text not null, "voter_hash" text not null, "is_demo" boolean not null default false, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_review_helpful_vote_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_helpful_vote_deleted_at" ON "pod_review_helpful_vote" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_helpful_vote_review_id" ON "pod_review_helpful_vote" ("review_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_helpful_vote_is_demo" ON "pod_review_helpful_vote" ("is_demo") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pod_review_helpful_vote_unique" ON "pod_review_helpful_vote" ("review_id", "voter_hash") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "pod_review_helpful_vote" cascade;`);
    this.addSql(`drop table if exists "pod_review_photo" cascade;`);
    this.addSql(`drop index if exists "IDX_pod_review_is_demo";`);
    this.addSql(`alter table if exists "pod_review" drop column if exists "is_demo";`);
  }

}
