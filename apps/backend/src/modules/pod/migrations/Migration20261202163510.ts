import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261202163510 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "pod_template" drop constraint if exists "pod_template_handle_unique";`);
    this.addSql(`alter table if exists "pod_supplier" drop constraint if exists "pod_supplier_code_unique";`);
    this.addSql(`alter table if exists "pod_design" drop constraint if exists "pod_design_uid_unique";`);
    this.addSql(`create table if not exists "pod_design" ("id" text not null, "uid" text not null, "title" text not null, "pitch" text not null, "tags" jsonb not null, "art_image_paths" jsonb not null, "sample_values" jsonb null, "overrides" jsonb null, "status" text check ("status" in ('draft', 'ready')) not null default 'draft', "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_design_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pod_design_uid_unique" ON "pod_design" ("uid") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_design_deleted_at" ON "pod_design" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "pod_supplier" ("id" text not null, "code" text not null, "name" text not null, "adapter_key" text not null, "active" boolean not null default true, "ship_from_countries" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_supplier_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pod_supplier_code_unique" ON "pod_supplier" ("code") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_supplier_deleted_at" ON "pod_supplier" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "pod_supply_source" ("id" text not null, "template_handle" text not null, "variant_option_values" jsonb not null, "variant_key" text not null, "supplier_code" text not null, "supplier_sku" text not null, "base_cost" real not null, "currency" text not null default 'USD', "production_days_min" integer not null, "production_days_max" integer not null, "ship_from_country" text not null, "destination_countries" jsonb not null, "priority" integer not null default 1, "active" boolean not null default true, "placeholder" boolean not null default false, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_supply_source_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_supply_source_template_handle" ON "pod_supply_source" ("template_handle") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_supply_source_variant_key" ON "pod_supply_source" ("variant_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_supply_source_supplier_code" ON "pod_supply_source" ("supplier_code") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_supply_source_deleted_at" ON "pod_supply_source" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "pod_template" ("id" text not null, "handle" text not null, "version" integer not null default 1, "name" text not null, "product_type" text not null, "category_path" text not null, "print_area" jsonb not null, "personaliser_config" jsonb not null, "option_axes" jsonb not null, "size_chart" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_template_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pod_template_handle_unique" ON "pod_template" ("handle") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_template_deleted_at" ON "pod_template" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "pod_design" cascade;`);

    this.addSql(`drop table if exists "pod_supplier" cascade;`);

    this.addSql(`drop table if exists "pod_supply_source" cascade;`);

    this.addSql(`drop table if exists "pod_template" cascade;`);
  }

}
