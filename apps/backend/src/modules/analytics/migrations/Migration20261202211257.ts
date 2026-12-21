import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261202211257 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "pod_storefront_event" ("id" text not null, "event_name" text not null, "product_id" text null, "product_handle" text null, "session_hash" text not null, "path" text null, "metadata" jsonb null, "is_bot" boolean not null default false, "occurred_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_storefront_event_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_storefront_event_deleted_at" ON "pod_storefront_event" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_sfevt_name" ON "pod_storefront_event" ("event_name") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_sfevt_product_id" ON "pod_storefront_event" ("product_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_sfevt_product_handle" ON "pod_storefront_event" ("product_handle") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_sfevt_session_hash" ON "pod_storefront_event" ("session_hash") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_sfevt_occurred_at" ON "pod_storefront_event" ("occurred_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_sfevt_name_product_occurred" ON "pod_storefront_event" ("event_name", "product_id", "occurred_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "pod_storefront_event" cascade;`);
  }

}
