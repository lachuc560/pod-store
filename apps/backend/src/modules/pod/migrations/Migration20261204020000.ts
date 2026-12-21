import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261204020000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "post_order_task" (
        "id" text not null,
        "order_id" text not null,
        "cart_id" text null,
        "task" text not null,
        "status" text not null default 'pending',
        "attempts" integer not null default 0,
        "payload" jsonb null,
        "last_error" text null,
        "completed_at" timestamptz null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null,
        constraint "post_order_task_pkey" primary key ("id")
      );
    `)
    this.addSql(`
      do $$
      begin
        if not exists (
          select 1 from pg_constraint where conname = 'CHK_post_order_task_status'
        ) then
          alter table "post_order_task"
            add constraint "CHK_post_order_task_status"
            check ("status" in ('pending', 'done', 'failed'));
        end if;
      end $$;
    `)
    this.addSql(
      `create unique index if not exists "IDX_post_order_task_order_task_unique" on "post_order_task" ("order_id", "task") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_post_order_task_status_attempts" on "post_order_task" ("status", "attempts", "created_at") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_post_order_task_cart_id" on "post_order_task" ("cart_id") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_post_order_task_deleted_at" on "post_order_task" ("deleted_at") where deleted_at is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "post_order_task" cascade;`)
  }
}
