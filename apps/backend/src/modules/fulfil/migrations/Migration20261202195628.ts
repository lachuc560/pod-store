import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261202195628 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "fulfil_request" drop constraint if exists "fulfil_request_idempotency_key_unique";`);
    this.addSql(`alter table if exists "fulfil_order_state" drop constraint if exists "fulfil_order_state_order_id_unique";`);
    this.addSql(`alter table if exists "fulfil_order_line" drop constraint if exists "fulfil_order_line_order_line_item_id_unique";`);
    this.addSql(`create table if not exists "fulfil_order_line" ("id" text not null, "order_id" text not null, "order_line_item_id" text not null, "product_title" text not null, "variant_id" text null, "variant_title" text null, "template_handle" text null, "variant_key" text null, "quantity" integer not null default 1, "unit_price_minor" integer not null default 0, "line_revenue_minor" integer not null default 0, "snapshot_id" text null, "supplier_code" text null, "supplier_sku" text null, "ship_from_country" text null, "cost_minor" integer null, "cost_currency" text null, "cost_is_placeholder" boolean not null default true, "routing_rule_matched" text null, "routing_reason" text null, "print_file_key" text null, "print_file_dev_path" text null, "print_width_px" integer null, "print_height_px" integer null, "manual_review" boolean not null default false, "manual_review_reasons" jsonb null, "request_id" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "fulfil_order_line_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_order_line_order_id" ON "fulfil_order_line" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_fulfil_order_line_order_line_item_id_unique" ON "fulfil_order_line" ("order_line_item_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_order_line_deleted_at" ON "fulfil_order_line" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_order_line_supplier" ON "fulfil_order_line" ("supplier_code") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_order_line_request_id" ON "fulfil_order_line" ("request_id") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "fulfil_order_state" ("id" text not null, "order_id" text not null, "order_number" text null, "customer_email" text null, "destination_country" text null, "status" text not null default 'new', "attention_reason" text null, "manual_review" boolean not null default false, "manual_review_reasons" jsonb null, "currency" text not null default 'USD', "revenue_minor" integer not null default 0, "cost_minor" integer not null default 0, "margin_minor" integer not null default 0, "cost_is_estimate" boolean not null default true, "cancelled_at" timestamptz null, "cancel_reason" text null, "last_synced_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "fulfil_order_state_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_fulfil_order_state_order_id_unique" ON "fulfil_order_state" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_order_state_deleted_at" ON "fulfil_order_state" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_order_state_status" ON "fulfil_order_state" ("status") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "fulfil_request" ("id" text not null, "order_id" text not null, "supplier_code" text not null, "adapter_key" text not null, "effective_adapter_key" text not null, "ship_from_country" text not null, "idempotency_key" text not null, "status" text not null default 'pending', "supplier_reference" text null, "is_dry_run" boolean not null default true, "payload_json" jsonb null, "payload_log_path" text null, "manual_export_csv_path" text null, "manual_bundle_dir" text null, "tracking_carrier" text null, "tracking_number" text null, "tracking_url" text null, "shipped_at" timestamptz null, "delivered_at" timestamptz null, "shipped_email_sent_at" timestamptz null, "error_message" text null, "attempt_count" integer not null default 0, "submitted_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "fulfil_request_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_request_order_id" ON "fulfil_request" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_request_supplier" ON "fulfil_request" ("supplier_code") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_fulfil_request_idempotency_key_unique" ON "fulfil_request" ("idempotency_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_request_deleted_at" ON "fulfil_request" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_fulfil_request_status" ON "fulfil_request" ("status") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "fulfil_order_line" cascade;`);

    this.addSql(`drop table if exists "fulfil_order_state" cascade;`);

    this.addSql(`drop table if exists "fulfil_request" cascade;`);
  }

}
