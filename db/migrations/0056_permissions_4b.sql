-- Phase 4b, Task 1 (6/6): the DB copy of the permission tables for the three new permissions (the TypeScript constants in
-- packages/shared/src/permissions.ts are the source; db/reporting.test.ts compares the two).
--   invitations        Intake Only, Case Worker, Country Manager, System Admin (not locked)
--   messaging_settings System Admin only (locked)
--   consent_migration  System Admin only (locked)
-- `messages` already exists and is used for the Messages page.
insert into app.known_permissions (permission) values ('invitations'), ('messaging_settings'), ('consent_migration');

insert into app.role_permissions (role, permission) values
  ('intake_only', 'invitations'),
  ('case_worker', 'invitations'),
  ('country_manager', 'invitations'),
  ('system_admin', 'invitations'),
  ('system_admin', 'messaging_settings'),
  ('system_admin', 'consent_migration');

insert into app.locked_permissions (permission, role) values
  ('messaging_settings', 'system_admin'),
  ('consent_migration', 'system_admin');
