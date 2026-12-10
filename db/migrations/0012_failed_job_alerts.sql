-- Failed-job alerting state, kept out of pg-boss's own schema (a pg-boss schema reset must not
-- lose it) and out of reach of the request-facing role: only app_worker reads/writes the alert
-- ledger, so app_api cannot insert rows that would suppress an alert.
create table app.failed_job_alerts (
  job_id uuid primary key,
  queue text not null,
  alerted_at timestamptz not null default now()
);
grant select, insert on app.failed_job_alerts to app_worker;

-- One row, bumped by every successful jobs.failed-watch run. /health reads it to notice the
-- watch itself dying. app_api may read (health) but not write.
create table app.job_watch_heartbeat (
  id boolean primary key default true check (id),
  last_run timestamptz not null
);
grant select, insert, update on app.job_watch_heartbeat to app_worker;
grant select on app.job_watch_heartbeat to app_api;
