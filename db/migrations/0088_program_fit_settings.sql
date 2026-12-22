-- Phase 5b, Task 6 (owner decision): two program settings read by program fit instead of program codes.
-- choose_children: on Confirm, staff choose which children (under 18 with the Orphan tag) to put forward.
-- extra_cash_details: on Confirm, staff record what the cash is for and the amount requested.
-- System Admins change them on the Programs screen (`programs` permission); the row audit on programs (0004) records it.
alter table programs add column choose_children boolean not null default false;
alter table programs add column extra_cash_details boolean not null default false;

-- ONE-OFF data update: switch the settings on for the programs that exist today. Real codes are not known here, so it
-- matches the current code or the English / Arabic name, ignoring case. Programs added later are set on the Programs screen.
update programs set choose_children = true
where lower(code) in ('orphan', 'orph', 'orphan_sponsorship')
   or name_en ilike '%orphan%sponsor%'
   or name_ar like '%كفالة%أيتام%' or name_ar like '%كفالة يتيم%';

update programs set extra_cash_details = true
where lower(code) in ('general_cash', 'cash')
   or name_en ilike '%general cash%'
   or name_ar like '%نقد%عام%' or name_ar like '%مساعدة نقدية%';
