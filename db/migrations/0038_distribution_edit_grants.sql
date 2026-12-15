-- Editing a distribution (Phase 3b, Task 4): items are replaced as a set while it is pending with no recipients (the
-- 0037 guard enforces that), and the partner budgets are replaced as a set until close.
grant update, delete on distribution_items to app_api;
grant delete on distribution_funding to app_api;
