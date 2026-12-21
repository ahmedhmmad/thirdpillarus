-- Phase 4c, Task 3: how many times an application item was decided or undone. It numbers the decision's message key
-- (decision:<item>:<n>:<purpose>), so a message cancelled by an undo never blocks the next decision's. Add-only; existing rows start at 0.
alter table review_items add column decision_count int not null default 0;
