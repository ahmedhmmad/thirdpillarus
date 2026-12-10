-- Task 10: role removal, unlock approvals.
-- Roles are removed by deleting the row (every change is captured by the row audit trigger).
grant delete on user_country_roles, user_permission_overrides to app_api;

-- Unlocking a country needs two different system admins within 24 hours.
-- An approval is consumed when it unlocks (or when the country is locked again).
create table country_unlock_approvals (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  admin_user_id uuid not null references users (id),
  approved_at timestamptz not null default now(),
  consumed_at timestamptz
);
create index country_unlock_approvals_open on country_unlock_approvals (country_id) where consumed_at is null;
grant select, insert, update on country_unlock_approvals to app_api;
select app.attach_audit('country_unlock_approvals');
