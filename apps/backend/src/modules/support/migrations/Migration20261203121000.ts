import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261203121000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "support_ticket" (
        "id" text not null,
        "ticket_number" text not null,
        "topic" text not null,
        "order_number" text null,
        "product_handle" text null,
        "product_title" text null,
        "email" text not null,
        "message" text not null,
        "photo_url" text null,
        "status" text check ("status" in ('new', 'open', 'closed')) not null default 'new',
        "reply_note" text null,
        "replied_at" timestamptz null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null,
        constraint "support_ticket_pkey" primary key ("id"),
        constraint "support_ticket_ticket_number_unique" unique ("ticket_number")
      );
    `)
    this.addSql(
      `create index if not exists "IDX_support_ticket_status" on "support_ticket" ("status") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_support_ticket_email" on "support_ticket" ("email") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_support_ticket_topic" on "support_ticket" ("topic") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_support_ticket_deleted_at" on "support_ticket" ("deleted_at") where deleted_at is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "support_ticket" cascade;`)
  }
}
