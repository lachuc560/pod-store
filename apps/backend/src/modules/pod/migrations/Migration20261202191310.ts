import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261202191310 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "pod_webhook_event" drop constraint if exists "pod_webhook_event_dedupe_key_unique";`);
    this.addSql(`alter table if exists "pod_idempotency_key" drop constraint if exists "pod_idempotency_key_composite_key_unique";`);
    this.addSql(`create table if not exists "pod_idempotency_key" ("id" text not null, "scope" text not null, "idempotency_key" text not null, "composite_key" text not null, "request_hash" text not null, "status_code" integer not null, "response_body" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_idempotency_key_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pod_idempotency_key_composite_key_unique" ON "pod_idempotency_key" ("composite_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_idempotency_key_deleted_at" ON "pod_idempotency_key" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "pod_webhook_event" ("id" text not null, "provider" text not null, "event_id" text not null, "event_type" text not null, "dedupe_key" text not null, "payload_hash" text not null, "processed_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "pod_webhook_event_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_pod_webhook_event_dedupe_key_unique" ON "pod_webhook_event" ("dedupe_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_webhook_event_deleted_at" ON "pod_webhook_event" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "pod_idempotency_key" cascade;`);

    this.addSql(`drop table if exists "pod_webhook_event" cascade;`);
  }

}
