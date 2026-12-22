-- Country Managers see Programs read-only by default (owner's decision, 2026-12-22), like Case Workers. Editing (`programs`) stays with
-- System Admins, who can add it for one person. Same list as ROLE_PERMISSIONS in packages/shared (compared by db/reporting.test.ts).
-- Recovery: delete the row.
insert into app.role_permissions (role, permission) values ('country_manager', 'programs_view');
