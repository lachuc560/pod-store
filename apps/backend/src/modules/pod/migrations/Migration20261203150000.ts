import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261203150000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "pod_upload" add column if not exists "purpose" text not null default 'personalisation';`
    )
    this.addSql(
      `alter table if exists "pod_upload" add column if not exists "owner_key" text null;`
    )
    this.addSql(
      `alter table if exists "pod_upload" add column if not exists "attached_entity_type" text null;`
    )
    this.addSql(
      `alter table if exists "pod_upload" add column if not exists "attached_entity_id" text null;`
    )
    this.addSql(
      `update "pod_upload" set "owner_key" = "owner_token" where "owner_key" is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_upload_purpose_owner_key" on "pod_upload" ("purpose", "owner_key") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_upload_attached_entity" on "pod_upload" ("attached_entity_type", "attached_entity_id") where deleted_at is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_pod_upload_attached_entity";`)
    this.addSql(`drop index if exists "IDX_pod_upload_purpose_owner_key";`)
    this.addSql(`alter table if exists "pod_upload" drop column if exists "attached_entity_id";`)
    this.addSql(`alter table if exists "pod_upload" drop column if exists "attached_entity_type";`)
    this.addSql(`alter table if exists "pod_upload" drop column if exists "owner_key";`)
    this.addSql(`alter table if exists "pod_upload" drop column if exists "purpose";`)
  }
}
