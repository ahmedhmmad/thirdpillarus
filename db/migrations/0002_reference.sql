create table currencies (
  code char(3) primary key,
  minor_digits smallint not null check (minor_digits between 0 and 4),
  created_at timestamptz not null default now(),
  created_by uuid
);

insert into currencies (code, minor_digits) values
  ('USD', 2), ('EGP', 2), ('ILS', 2), ('JOD', 3);

create table countries (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z]{2}$'),
  name_ar text not null,
  name_en text not null,
  currency char(3) not null references currencies (code),
  phone_code text not null,
  time_zone text not null,
  settings jsonb not null default '{}'::jsonb,
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid
);

insert into countries (code, name_ar, name_en, currency, phone_code, time_zone) values
  ('EG', 'مصر', 'Egypt', 'EGP', '+20', 'Africa/Cairo'),
  ('GZ', 'غزة', 'Gaza', 'ILS', '+970', 'Asia/Gaza'),
  ('WB', 'الضفة الغربية', 'West Bank', 'ILS', '+970', 'Asia/Hebron');

create table programs (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name_ar text not null,
  name_en text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid
);

create table program_countries (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references programs (id),
  country_id uuid not null references countries (id),
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (program_id, country_id)
);

grant select on currencies, countries, programs, program_countries
  to app_api, app_worker, app_hooks, app_public;
grant insert, update on programs, program_countries to app_api;
grant update on countries to app_api;
grant select on currencies, countries, programs, program_countries to app_migrator;
