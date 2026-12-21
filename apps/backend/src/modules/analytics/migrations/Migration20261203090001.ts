import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261203090001 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "pod_storefront_event" add column if not exists "is_demo" boolean not null default false;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_sfevt_is_demo" ON "pod_storefront_event" ("is_demo") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "pod_product_order_counter" ("id" text not null, "product_id" text not null, "product_handle" text not null, "orders_30d" integer not null default 0, "is_demo" boolean not null default false, "recorded_at" timestamptz not null default now(), "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_product_order_counter_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_poc_deleted_at" ON "pod_product_order_counter" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_poc_product_id" ON "pod_product_order_counter" ("product_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_poc_is_demo" ON "pod_product_order_counter" ("is_demo") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_poc_recorded_at" ON "pod_product_order_counter" ("recorded_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "pod_product_order_counter" cascade;`);
    this.addSql(`drop index if exists "IDX_pod_sfevt_is_demo";`);
    this.addSql(`alter table if exists "pod_storefront_event" drop column if exists "is_demo";`);
  }

}
