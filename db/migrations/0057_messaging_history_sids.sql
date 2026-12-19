-- Phase 4b, Task 3 follow-up: a history row must describe the whole set that was active, so a rollback restores the
-- account SID, API key SID and Turnstile site key together with the secret versions. None of these is secret.
-- Rows written before this migration have no SIDs (nothing is backfilled): rolling back to one is refused.
-- Recovery: forward fix only.
alter table messaging_config_history
  add column account_sid text,
  add column api_key_sid text,
  add column turnstile_site_key text;
