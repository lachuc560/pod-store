import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261202172433 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "pod_supply_source" drop constraint if exists "pod_supply_source_identity_unique";`);
    this.addSql(`alter table if exists "newsletter_subscriber" drop constraint if exists "newsletter_subscriber_email_unique";`);
    this.addSql(`create table if not exists "newsletter_subscriber" ("id" text not null, "email" text not null, "consented_at" timestamptz not null, "source" text not null default 'storefront-footer', "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "newsletter_subscriber_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_newsletter_subscriber_email_unique" ON "newsletter_subscriber" ("email") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_newsletter_subscriber_deleted_at" ON "newsletter_subscriber" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "pod_supply_source" add column if not exists "cost_minor" integer;`);
    this.addSql(`update "pod_supply_source" set "cost_minor" = round("base_cost"::numeric * 100)::integer where "cost_minor" is null;`);
    this.addSql(`alter table if exists "pod_supply_source" alter column "cost_minor" set not null;`);
    this.addSql(`alter table if exists "pod_supply_source" drop column if exists "base_cost";`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pod_supply_source_identity_unique" ON "pod_supply_source" ("supplier_code", "template_handle", "variant_key", "ship_from_country") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "newsletter_subscriber" cascade;`);

    this.addSql(`drop index if exists "IDX_pod_supply_source_identity_unique";`);
    this.addSql(`alter table if exists "pod_supply_source" add column if not exists "base_cost" real;`);
    this.addSql(`update "pod_supply_source" set "base_cost" = ("cost_minor"::real / 100.0) where "base_cost" is null;`);
    this.addSql(`alter table if exists "pod_supply_source" alter column "base_cost" set not null;`);
    this.addSql(`alter table if exists "pod_supply_source" drop column if exists "cost_minor";`);
  }

}
