import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261215101733 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      alter table "newsletter_subscriber"
        add column if not exists "consent_source" text null,
        add column if not exists "unsubscribed_at" timestamptz null,
        add column if not exists "unsubscribe_source" text null,
        add column if not exists "welcome_status" text not null default 'none',
        add column if not exists "welcome_claimed_at" timestamptz null,
        add column if not exists "welcome_sent_at" timestamptz null;
    `)
    this.addSql(
      `update "newsletter_subscriber" set "consent_source" = "source" where "consent_source" is null;`
    )
    this.addSql(
      `create index if not exists "IDX_newsletter_subscriber_welcome_pending" on "newsletter_subscriber" ("consented_at") where welcome_status = 'pending' and deleted_at is null;`
    )
    this.addSql(`
      create table if not exists "pod_cart_reminder" (
        "id" text not null,
        "cart_id" text not null,
        "email" text not null,
        "consented_at" timestamptz not null,
        "status" text not null default 'pending',
        "status_reason" text null,
        "claimed_at" timestamptz null,
        "sent_at" timestamptz null,
        "recovered_at" timestamptz null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null,
        constraint "pod_cart_reminder_pkey" primary key ("id"),
        constraint "CHK_pod_cart_reminder_status" check ("status" in ('pending', 'withdrawn', 'sending', 'sent', 'unknown', 'skipped', 'expired'))
      );
    `)
    this.addSql(
      `create unique index if not exists "IDX_pod_cart_reminder_cart_id_unique" on "pod_cart_reminder" ("cart_id") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_cart_reminder_status" on "pod_cart_reminder" ("status") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_cart_reminder_email" on "pod_cart_reminder" ("email") where deleted_at is null;`
    )
    this.addSql(
      `create index if not exists "IDX_pod_cart_reminder_deleted_at" on "pod_cart_reminder" ("deleted_at") where deleted_at is null;`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "pod_cart_reminder" cascade;`)
    this.addSql(`drop index if exists "IDX_newsletter_subscriber_welcome_pending";`)
    this.addSql(`
      alter table "newsletter_subscriber"
        drop column if exists "welcome_sent_at",
        drop column if exists "welcome_claimed_at",
        drop column if exists "welcome_status",
        drop column if exists "unsubscribe_source",
        drop column if exists "unsubscribed_at",
        drop column if exists "consent_source";
    `)
  }
}
