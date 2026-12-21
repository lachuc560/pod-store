import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261203080000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "pod_review" add column if not exists "source" text null, add column if not exists "source_url" text null, add column if not exists "order_ref" text null, add column if not exists "reviewed_at" timestamptz null;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_pod_review_source" ON "pod_review" ("source") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_pod_review_source";`);
    this.addSql(`alter table if exists "pod_review" drop column if exists "source", drop column if exists "source_url", drop column if exists "order_ref", drop column if exists "reviewed_at";`);
  }

}
