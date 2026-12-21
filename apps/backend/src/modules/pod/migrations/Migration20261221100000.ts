import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261221100000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "pod_design"
        add column if not exists "source" text not null default 'repo_seed',
        add column if not exists "price_override" numeric null,
        add column if not exists "compare_at_price_override" numeric null,
        add column if not exists "external_ref" text null;
    `)
    this.addSql(
      `create index if not exists "IDX_pod_design_source" on "pod_design" ("source") where deleted_at is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_pod_design_source";`)
    this.addSql(`
      alter table "pod_design"
        drop column if exists "external_ref",
        drop column if exists "compare_at_price_override",
        drop column if exists "price_override",
        drop column if exists "source";
    `)
  }
}
