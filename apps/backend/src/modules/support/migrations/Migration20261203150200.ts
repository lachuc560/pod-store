import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261203150200 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "support_ticket" add column if not exists "photo_upload_id" text null;`
    )
    this.addSql(
      `alter table if exists "support_ticket" add column if not exists "idempotency_key" text null;`
    )
    this.addSql(
      `alter table if exists "support_ticket" add column if not exists "email_sent" boolean not null default false;`
    )
    this.addSql(
      `create unique index if not exists "IDX_support_ticket_idempotency_key_unique" on "support_ticket" ("idempotency_key") where "idempotency_key" is not null and deleted_at is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_support_ticket_idempotency_key_unique";`)
    this.addSql(`alter table if exists "support_ticket" drop column if exists "email_sent";`)
    this.addSql(`alter table if exists "support_ticket" drop column if exists "idempotency_key";`)
    this.addSql(`alter table if exists "support_ticket" drop column if exists "photo_upload_id";`)
  }
}
