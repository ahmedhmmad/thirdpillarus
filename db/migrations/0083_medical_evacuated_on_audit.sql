-- The evacuation date joins the other medical answers in the audit trigger (its value is masked, like `evacuated`).
-- Same call as 0021 with one more sensitive column; the trigger is dropped and recreated, nothing else changes.
-- Recovery: forward fix only (re-run attach_audit with the previous column list).
select app.attach_audit('medical_needs', array['conditions', 'diagnosis', 'treatment', 'urgency', 'mobility', 'evacuated', 'evacuated_on', 'monthly_cost_minor', 'monthly_cost_currency', 'details']);
