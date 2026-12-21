import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261202183945 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "pod_upload" drop constraint if exists "pod_upload_storage_key_unique";`);
    this.addSql(`create table if not exists "personalisation_snapshot" ("id" text not null, "template_handle" text not null, "template_version" integer not null, "config_fingerprint" text not null, "variant_id" text not null, "resolved_config" jsonb not null, "canonical_answers" jsonb not null, "selected_supply_source" jsonb null, "low_resolution" boolean not null default false, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "personalisation_snapshot_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_personalisation_snapshot_deleted_at" ON "personalisation_snapshot" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "pod_upload" ("id" text not null, "storage_key" text not null, "byte_size" integer not null, "width" integer not null, "height" integer not null, "content_type" text not null, "owner_token" text not null, "attached_cart_id" text null, "attached_order_id" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_upload_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pod_upload_storage_key_unique" ON "pod_upload" ("storage_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_upload_deleted_at" ON "pod_upload" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "pod_design" add column if not exists "demo" boolean not null default false;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "personalisation_snapshot" cascade;`);

    this.addSql(`drop table if exists "pod_upload" cascade;`);

    this.addSql(`alter table if exists "pod_design" drop column if exists "demo";`);
  }

}
