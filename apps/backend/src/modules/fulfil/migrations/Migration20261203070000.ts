import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261203070000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "fulfil_reroute" ("id" text not null, "order_id" text not null, "status" text not null default 'planned', "target_supplier_code" text not null, "actor" text not null, "reason" text null, "line_item_ids" jsonb not null, "old_request_ids" jsonb not null, "new_request_ids" jsonb null, "steps" jsonb not null, "error_message" text null, "completed_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "fulfil_reroute_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_reroute_order_id" ON "fulfil_reroute" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_reroute_status" ON "fulfil_reroute" ("status") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_reroute_deleted_at" ON "fulfil_reroute" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_fulfil_reroute_active_order_unique" ON "fulfil_reroute" ("order_id") WHERE deleted_at IS NULL AND status IN ('planned', 'cancelling_old', 'creating_replacement');`);

    this.addSql(`alter table if exists "fulfil_order_line" add column if not exists "review_approved_print_file_key" text null, add column if not exists "review_approved_print_spec_hash" text null;`);

    this.addSql(`alter table if exists "fulfil_email_outbox" add column if not exists "claim_token" text null, add column if not exists "claimed_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "fulfil_reroute" cascade;`);
    this.addSql(`alter table if exists "fulfil_order_line" drop column if exists "review_approved_print_file_key", drop column if exists "review_approved_print_spec_hash";`);
    this.addSql(`alter table if exists "fulfil_email_outbox" drop column if exists "claim_token", drop column if exists "claimed_at";`);
  }

}
