import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261215223000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      create table if not exists "support_ticket_reply" (
        "id" text not null,
        "ticket_id" text not null,
        "body" text not null,
        "to_email" text not null,
        "author_id" text null,
        "author_name" text null,
        "idempotency_key" text not null,
        "status" text check ("status" in ('pending', 'sending', 'sent', 'failed', 'unknown')) not null default 'pending',
        "attempts" integer not null default 0,
        "claim_token" text null,
        "claimed_at" timestamptz null,
        "sent_at" timestamptz null,
        "last_error" text null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null,
        constraint "support_ticket_reply_pkey" primary key ("id")
      );
    `)
    this.addSql(
      `create index if not exists "IDX_support_ticket_reply_ticket" on "support_ticket_reply" ("ticket_id") where deleted_at is null;`
    )
    this.addSql(
      `create unique index if not exists "IDX_support_ticket_reply_ticket_key_unique" on "support_ticket_reply" ("ticket_id", "idempotency_key") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_support_ticket_reply_deleted_at" on "support_ticket_reply" ("deleted_at") where deleted_at is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "support_ticket_reply" cascade;`)
  }
}
