-- Families are assigned to a case worker. "Nobody" is one thing: case_worker_id null. The public form's system user follows nobody up, so it is
-- cleared as case worker; created_by keeps it (own_intake reads created_by, which never changes).
-- As in 0030 and 0054 the owner lifts FORCE for this one statement: households give the owner a read policy only, so the update would
-- silently match nothing. The row trigger audits each family changed, with no user.
-- Recovery: forward fix only. The families cleared here are those whose created_by is a system user.
alter table households no force row level security;
update households h set case_worker_id = null
  from users u where u.id = h.case_worker_id and u.is_system;
alter table households force row level security;

-- a same-home visit copied that system user from its newer family
update home_match_reviews m set assigned_to = null, updated_at = now()
  from users u where u.id = m.assigned_to and u.is_system;

-- one person's families (or nobody's), in the list's order
create index households_case_worker on households (country_id, case_worker_id, head_sort_name collate "ar-x-icu", id);
