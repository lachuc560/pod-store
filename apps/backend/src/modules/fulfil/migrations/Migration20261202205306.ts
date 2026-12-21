import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261202205306 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "fulfil_request" drop constraint if exists "fulfil_request_order_supplier_origin_gen_unique";`);
    this.addSql(`alter table if exists "fulfil_setting" drop constraint if exists "fulfil_setting_key_unique";`);
    this.addSql(`alter table if exists "fulfil_email_outbox" drop constraint if exists "fulfil_email_outbox_req_tracking_unique";`);
    this.addSql(`create table if not exists "fulfil_audit_log" ("id" text not null, "order_id" text not null, "request_id" text null, "action" text not null, "actor" text not null, "from_state" text null, "to_state" text null, "reason" text null, "supplier_reference" text null, "generation" integer null, "affected_lines" jsonb null, "metadata" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "fulfil_audit_log_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_audit_order" ON "fulfil_audit_log" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_audit_log_deleted_at" ON "fulfil_audit_log" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_audit_action" ON "fulfil_audit_log" ("action") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_audit_request" ON "fulfil_audit_log" ("request_id") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "fulfil_email_outbox" ("id" text not null, "request_id" text not null, "order_id" text not null, "tracking_number" text not null, "customer_email" text not null, "payload_json" jsonb not null, "status" text not null default 'pending', "attempts" integer not null default 0, "max_attempts" integer not null default 5, "next_attempt_at" timestamptz null, "sent_at" timestamptz null, "last_error" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "fulfil_email_outbox_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_email_outbox_request" ON "fulfil_email_outbox" ("request_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_email_outbox_order" ON "fulfil_email_outbox" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_email_outbox_deleted_at" ON "fulfil_email_outbox" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_email_outbox_status" ON "fulfil_email_outbox" ("status") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_fulfil_email_outbox_req_tracking_unique" ON "fulfil_email_outbox" ("request_id", "tracking_number") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "fulfil_setting" ("id" text not null, "key" text not null, "value" text not null, "updated_by" text null, "reason" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "fulfil_setting_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_fulfil_setting_key_unique" ON "fulfil_setting" ("key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_setting_deleted_at" ON "fulfil_setting" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "fulfil_order_line" add column if not exists "design_uid" text null, add column if not exists "print_mode" text not null default 'art-and-text', add column if not exists "print_art_path" text null, add column if not exists "supply_source_id" text null, add column if not exists "routing_rules_version" integer null, add column if not exists "routed_at" timestamptz null, add column if not exists "print_spec_hash" text null, add column if not exists "review_approved_by" text null, add column if not exists "review_approved_at" timestamptz null, add column if not exists "cancelled" boolean not null default false;`);

    this.addSql(`alter table if exists "fulfil_order_state" add column if not exists "review_approved_by" text null, add column if not exists "review_approved_at" timestamptz null, add column if not exists "cost_currency" text null, add column if not exists "margin_unavailable_reason" text null, add column if not exists "scheduled_submit_after" timestamptz null, add column if not exists "cancel_requested_at" timestamptz null, add column if not exists "cancel_requested_by" text null, add column if not exists "claim_token" text null, add column if not exists "claimed_at" timestamptz null;`);
    this.addSql(`alter table if exists "fulfil_order_state" alter column "margin_minor" drop default;`);
    this.addSql(`alter table if exists "fulfil_order_state" alter column "margin_minor" type integer using ("margin_minor"::integer);`);
    this.addSql(`alter table if exists "fulfil_order_state" alter column "margin_minor" drop not null;`);

    this.addSql(`alter table if exists "fulfil_request" add column if not exists "mode" text not null default 'dry-run', add column if not exists "generation" integer not null default 1, add column if not exists "claim_token" text null, add column if not exists "claimed_at" timestamptz null, add column if not exists "exported_at" timestamptz null, add column if not exists "upload_confirmed_by" text null, add column if not exists "upload_confirmed_at" timestamptz null, add column if not exists "review_approved_by" text null, add column if not exists "review_approved_at" timestamptz null, add column if not exists "links_reissued_at" timestamptz null, add column if not exists "last_polled_at" timestamptz null;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_fulfil_request_order_supplier_origin_gen_unique" ON "fulfil_request" ("order_id", "supplier_code", "ship_from_country", "generation") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "fulfil_audit_log" cascade;`);

    this.addSql(`drop table if exists "fulfil_email_outbox" cascade;`);

    this.addSql(`drop table if exists "fulfil_setting" cascade;`);

    this.addSql(`alter table if exists "fulfil_order_line" drop column if exists "design_uid", drop column if exists "print_mode", drop column if exists "print_art_path", drop column if exists "supply_source_id", drop column if exists "routing_rules_version", drop column if exists "routed_at", drop column if exists "print_spec_hash", drop column if exists "review_approved_by", drop column if exists "review_approved_at", drop column if exists "cancelled";`);

    this.addSql(`alter table if exists "fulfil_order_state" drop column if exists "review_approved_by", drop column if exists "review_approved_at", drop column if exists "cost_currency", drop column if exists "margin_unavailable_reason", drop column if exists "scheduled_submit_after", drop column if exists "cancel_requested_at", drop column if exists "cancel_requested_by", drop column if exists "claim_token", drop column if exists "claimed_at";`);

    this.addSql(`alter table if exists "fulfil_order_state" alter column "margin_minor" type integer using ("margin_minor"::integer);`);
    this.addSql(`alter table if exists "fulfil_order_state" alter column "margin_minor" set default 0;`);
    this.addSql(`alter table if exists "fulfil_order_state" alter column "margin_minor" set not null;`);

    this.addSql(`drop index if exists "IDX_fulfil_request_order_supplier_origin_gen_unique";`);
    this.addSql(`alter table if exists "fulfil_request" drop column if exists "mode", drop column if exists "generation", drop column if exists "claim_token", drop column if exists "claimed_at", drop column if exists "exported_at", drop column if exists "upload_confirmed_by", drop column if exists "upload_confirmed_at", drop column if exists "review_approved_by", drop column if exists "review_approved_at", drop column if exists "links_reissued_at", drop column if exists "last_polled_at";`);
  }

}
