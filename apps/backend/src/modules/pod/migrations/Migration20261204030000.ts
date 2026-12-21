import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261204030000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "post_order_task"
        add column if not exists "claimed_at" timestamptz null,
        add column if not exists "claim_token" text null;
    `)
    this.addSql(`
      alter table "post_order_task"
        drop constraint if exists "CHK_post_order_task_status";
    `)
    this.addSql(`
      alter table "post_order_task"
        add constraint "CHK_post_order_task_status"
        check ("status" in ('pending', 'running', 'done', 'failed'));
    `)
    this.addSql(`
      create index if not exists "IDX_post_order_task_status_claimed_at"
        on "post_order_task" ("status", "claimed_at")
        where deleted_at is null;
    `)
    this.addSql(`
      create index if not exists "IDX_pod_upload_status_updated_at"
        on "pod_upload" ("status", "updated_at")
        where deleted_at is null;
    `)
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_pod_upload_status_updated_at";`)
    this.addSql(`drop index if exists "IDX_post_order_task_status_claimed_at";`)
    this.addSql(`
      alter table "post_order_task"
        drop constraint if exists "CHK_post_order_task_status";
    `)
    this.addSql(`
      update "post_order_task" set "status" = 'pending' where "status" = 'running';
    `)
    this.addSql(`
      alter table "post_order_task"
        add constraint "CHK_post_order_task_status"
        check ("status" in ('pending', 'done', 'failed'));
    `)
    this.addSql(`
      alter table "post_order_task"
        drop column if exists "claim_token",
        drop column if exists "claimed_at";
    `)
  }
}
