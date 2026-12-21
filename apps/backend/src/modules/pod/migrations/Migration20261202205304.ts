import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261202205304 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "personalisation_snapshot" add column if not exists "font_hashes" jsonb null;`);

    this.addSql(`alter table if exists "pod_design" add column if not exists "print_art" jsonb null, add column if not exists "print_mode" text check ("print_mode" in ('art-and-text', 'text-only')) not null default 'art-and-text';`);

    this.addSql(`alter table if exists "pod_supplier" add column if not exists "mode" text check ("mode" in ('dry-run', 'manual', 'live')) not null default 'dry-run', add column if not exists "submissions_paused" boolean not null default false, add column if not exists "consecutive_poll_failures" integer not null default 0, add column if not exists "supplier_unreachable" boolean not null default false, add column if not exists "last_poll_error" text null, add column if not exists "last_poll_error_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "personalisation_snapshot" drop column if exists "font_hashes";`);

    this.addSql(`alter table if exists "pod_design" drop column if exists "print_art", drop column if exists "print_mode";`);

    this.addSql(`alter table if exists "pod_supplier" drop column if exists "mode", drop column if exists "submissions_paused", drop column if exists "consecutive_poll_failures", drop column if exists "supplier_unreachable", drop column if exists "last_poll_error", drop column if exists "last_poll_error_at";`);
  }

}
