import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261222100000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "fulfil_request" add column if not exists "shipments_json" jsonb null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "fulfil_request" drop column if exists "shipments_json";`);
  }

}
