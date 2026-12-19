-- 0069_template_not_submitted.sql
-- A Content template that was never submitted to WhatsApp is 'not_submitted', no longer 'missing' (which now only means "no longer in
-- Twilio"). Such a template can carry SMS: it may be mapped for a country that has no WhatsApp sender. WhatsApp still needs 'approved'.
-- Rows synced before this keep 'missing' until the next sync rewrites them. Recovery: forward fix only (the old check is a subset).
alter table twilio_templates drop constraint if exists twilio_templates_whatsapp_state_check;
alter table twilio_templates add constraint twilio_templates_whatsapp_state_check
  check (whatsapp_state in ('approved', 'pending', 'rejected', 'paused', 'disabled', 'missing', 'not_submitted'));
