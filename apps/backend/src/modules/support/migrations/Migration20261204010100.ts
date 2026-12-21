import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261204010100 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "support_ticket" add column if not exists "payload_fingerprint" text null;`
    )
    this.addSql(`drop index if exists "IDX_support_ticket_idempotency_key_unique";`)
    this.addSql(
      `create unique index if not exists "IDX_support_ticket_email_idempotency_key_unique" on "support_ticket" ("email", "idempotency_key") where "idempotency_key" is not null and deleted_at is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_support_ticket_email_idempotency_key_unique";`)
    this.addSql(
      `create unique index if not exists "IDX_support_ticket_idempotency_key_unique" on "support_ticket" ("idempotency_key") where "idempotency_key" is not null and deleted_at is null;`
    )
    this.addSql(
      `alter table if exists "support_ticket" drop column if exists "payload_fingerprint";`
    )
  }
}
