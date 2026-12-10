create table users (
  id uuid primary key default gen_random_uuid(),
  email citext not null unique,
  cognito_sub text unique,
  name_ar text,
  name_en text not null,
  locale text not null default 'ar' check (locale in ('ar', 'en')),
  deactivated_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid
);

create table user_country_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id),
  country_id uuid not null references countries (id),
  role text not null check (role in
    ('system_admin', 'country_manager', 'finance', 'case_worker', 'intake_only', 'view_only', 'sharia_reviewer')),
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (user_id, country_id, role)
);

create table user_permission_overrides (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id),
  country_id uuid not null references countries (id),
  permission text not null,
  effect text not null check (effect in ('grant', 'revoke')),
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (user_id, country_id, permission)
);

grant select, insert, update on users, user_country_roles, user_permission_overrides to app_api;
-- Pre-token-generation hook and worker only need to read identity.
grant select on users, user_country_roles, user_permission_overrides to app_hooks;
grant select on users to app_worker;
