import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261202211254 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "pod_review_invite" drop constraint if exists "pod_review_invite_token_hash_unique";`);
    this.addSql(`alter table if exists "pod_review_invite" drop constraint if exists "pod_review_invite_order_line_id_unique";`);
    this.addSql(`alter table if exists "pod_review" drop constraint if exists "pod_review_order_line_id_unique";`);
    this.addSql(`create table if not exists "pod_review" ("id" text not null, "product_id" text not null, "product_handle" text not null, "order_id" text not null, "order_line_id" text not null, "author_name" text not null, "author_email" text not null, "rating" integer not null, "title" text not null, "body" text not null, "photos" jsonb not null default '{"items":[]}', "verified" boolean not null default true, "status" text not null default 'pending', "moderation_note" text null, "moderated_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_review_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pod_review_order_line_id_unique" ON "pod_review" ("order_line_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_deleted_at" ON "pod_review" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_product_id" ON "pod_review" ("product_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_product_handle" ON "pod_review" ("product_handle") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_order_id" ON "pod_review" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_status" ON "pod_review" ("status") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "pod_review_invite" ("id" text not null, "order_id" text not null, "order_line_id" text not null, "product_id" text not null, "product_handle" text not null, "product_title" text not null, "customer_email" text not null, "customer_name" text null, "token_hash" text not null, "expires_at" timestamptz not null, "sent_at" timestamptz null, "used_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_review_invite_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pod_review_invite_order_line_id_unique" ON "pod_review_invite" ("order_line_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pod_review_invite_token_hash_unique" ON "pod_review_invite" ("token_hash") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_invite_deleted_at" ON "pod_review_invite" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_invite_order_id" ON "pod_review_invite" ("order_id") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "pod_review" cascade;`);

    this.addSql(`drop table if exists "pod_review_invite" cascade;`);
  }

}
