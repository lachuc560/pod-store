import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261204010000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "pod_upload" add column if not exists "status" text not null default 'ready';`
    )
    this.addSql(`
      do $$
      begin
        if not exists (
          select 1 from pg_constraint where conname = 'CHK_pod_upload_status'
        ) then
          alter table "pod_upload"
            add constraint "CHK_pod_upload_status"
            check ("status" in ('ready', 'attached', 'deleting'));
        end if;
      end $$;
    `)
    this.addSql(`
      update "pod_upload"
      set "status" = 'attached'
      where "status" = 'ready'
        and ("attached_cart_id" is not null or "attached_order_id" is not null or "attached_entity_id" is not null);
    `)
    this.addSql(
      `create index if not exists "IDX_pod_upload_status_created_at" on "pod_upload" ("status", "created_at") where deleted_at is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_pod_upload_status_created_at";`)
    this.addSql(
      `alter table if exists "pod_upload" drop constraint if exists "CHK_pod_upload_status";`
    )
    this.addSql(`alter table if exists "pod_upload" drop column if exists "status";`)
  }
}
