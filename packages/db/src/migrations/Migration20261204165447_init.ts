import { Migration } from '@mikro-orm/migrations';

export class Migration20261204165447_init extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table "accounts" ("id" bigserial primary key, "username" text not null, "password_hash" text not null, "role" text not null, "status" text not null default 'active', "must_change_password" boolean not null default true, "created_by" bigint null, "created_at" bigint not null, "updated_at" bigint not null, constraint accounts_status_check check (status in ('active', 'disabled')), constraint accounts_role_check check (role in ('admin', 'backend', 'service')));`);
    this.addSql(`alter table "accounts" add constraint "accounts_username_unique" unique ("username");`);

    this.addSql(`create table "audit_logs" ("id" bigserial primary key, "actor_id" bigint not null, "actor_username" text not null, "actor_role" text not null, "action" text not null, "target_account_id" bigint null, "target_username" text null, "detail" jsonb null, "ip" text null, "created_at" bigint not null);`);
    this.addSql(`create index "idx_audit_logs_target_account_id" on "audit_logs" ("target_account_id");`);
    this.addSql(`create index "idx_audit_logs_actor_id" on "audit_logs" ("actor_id");`);
    this.addSql(`create index "idx_audit_logs_created_at" on "audit_logs" ("created_at" desc);`);

    this.addSql(`create table "backend_profiles" ("account_id" bigint not null, "backend_id" text not null, "jwt_key_enc" text not null, "jwt_key_mask" text not null, "push_key_enc" text not null, "push_key_mask" text not null, "notify_url" text not null, "jwt_key_updated_at" bigint not null, "push_key_updated_at" bigint not null, constraint "backend_profiles_pkey" primary key ("account_id"));`);
    this.addSql(`alter table "backend_profiles" add constraint "backend_profiles_backend_id_unique" unique ("backend_id");`);

    this.addSql(`alter table "accounts" add constraint "accounts_created_by_foreign" foreign key ("created_by") references "accounts" ("id") on update cascade on delete no action;`);

    this.addSql(`alter table "audit_logs" add constraint "audit_logs_actor_id_foreign" foreign key ("actor_id") references "accounts" ("id") on update cascade on delete no action;`);
    this.addSql(`alter table "audit_logs" add constraint "audit_logs_target_account_id_foreign" foreign key ("target_account_id") references "accounts" ("id") on update cascade on delete no action;`);

    this.addSql(`alter table "backend_profiles" add constraint "backend_profiles_account_id_foreign" foreign key ("account_id") references "accounts" ("id") on update cascade on delete cascade;`);
  }

}
