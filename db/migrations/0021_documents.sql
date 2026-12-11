-- Document types, documents (presigned S3 uploads) and restricted medical records (Phase 2, Task 12).
-- Enum check lists copy DOCUMENT_CONTENT_TYPES and DOC_MISSING_REASONS in packages/shared/src/schemas/documents.ts.

-- ---- document types: global reference data, edited with the document_types permission (a locked one).
create table document_types (
  id uuid primary key default gen_random_uuid(),
  name_ar text not null check (length(trim(name_ar)) > 0),
  name_en text not null check (length(trim(name_en)) > 0),
  area text not null check (area in ('general', 'medical')),
  active boolean not null default true,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  unique (id, area)
);
create unique index document_types_name_en on document_types (lower(name_en));

-- Which document type each upload field of the forms defaults to. A null type means staff choose.
create table upload_field_defaults (
  field text primary key check (field ~ '^[a-z_]+$'),
  document_type_id uuid references document_types (id) on delete set null
);

insert into document_types (name_en, name_ar, area) values
  ('Photo for ID Card', 'صورة للبطاقة الشخصية', 'general'),
  ('National ID/Passport', 'الهوية الوطنية / جواز السفر', 'general'),
  ('Birth Certificate', 'شهادة الميلاد', 'general'),
  ('Visa Document', 'وثيقة التأشيرة', 'general'),
  ('Lease Agreement', 'عقد الإيجار', 'general'),
  ('Death Certificate', 'شهادة الوفاة', 'general'),
  ('Guardianship Document', 'وثيقة الوصاية', 'general'),
  ('Other Document', 'وثيقة أخرى', 'general'),
  ('MOU', 'مذكرة تفاهم', 'general'),
  ('Project Proposal', 'مقترح مشروع', 'general'),
  ('Partner Legal Document', 'وثيقة قانونية للشريك', 'general'),
  ('Surgical Records', 'سجلات العمليات الجراحية', 'medical'),
  ('Consultation Notes', 'ملاحظات الاستشارة', 'medical'),
  ('Doctor Visit Notes', 'ملاحظات زيارة الطبيب', 'medical'),
  ('Prescription Records', 'سجلات الوصفات الطبية', 'medical'),
  ('Hospital Invoice', 'فاتورة المستشفى', 'medical'),
  ('Other Medical Records', 'سجلات طبية أخرى', 'medical');

insert into upload_field_defaults (field, document_type_id)
select m.field, (select id from document_types where name_en = m.type_name)
from (values
  ('portrait_photo', 'Photo for ID Card'),
  ('id_document', 'National ID/Passport'),
  ('birth_certificate', 'Birth Certificate'),
  ('visa', 'Visa Document'),
  ('lease', 'Lease Agreement'),
  ('death_certificate', 'Death Certificate'),
  ('guardianship', 'Guardianship Document'),
  ('other_documents', 'Other Document'),
  ('partner_mou', 'MOU'),
  ('partner_legal', 'Partner Legal Document'),
  ('project_proposal', 'Project Proposal'),
  ('medical_record', null)
) as m (field, type_name);

grant select on document_types, upload_field_defaults to app_api, app_worker;
grant insert, update, delete on document_types to app_api;
grant insert, update, delete on upload_field_defaults to app_api;
revoke all on document_types, upload_field_defaults from app_hooks, app_migrator, app_public;

-- ---- the second RLS check: medical rows need the `medical` permission in the row's country.
-- The API sets app.medical_country_ids in withTx (transaction-local) from the user's effective `medical` countries.
create function app.can_medical(p_country uuid) returns boolean
language sql stable
as $$ select coalesce(p_country = any (string_to_array(nullif(current_setting('app.medical_country_ids', true), ''), ',')::uuid[]), false) $$;
revoke all on function app.can_medical(uuid) from public;
grant execute on function app.can_medical(uuid) to app_api;

-- ---- documents
create table documents (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  household_id uuid not null references households (id),
  person_id uuid not null references persons (id),
  document_type_id uuid not null,
  -- Copied from the type; the composite key below keeps it equal to the type's area.
  area text not null check (area in ('general', 'medical')),
  s3_key text unique,
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint check (size_bytes > 0 and size_bytes <= 10485760),
  content_type text check (content_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  status text not null check (status in ('pending_upload', 'uploaded', 'missing', 'requested')),
  missing_reason text check (missing_reason in ('lost', 'elsewhere', 'being_issued', 'never_had', 'other')),
  uploaded_at timestamptz,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  foreign key (document_type_id, area) references document_types (id, area),
  check (status not in ('pending_upload', 'uploaded') or (s3_key is not null and size_bytes is not null and content_type is not null)),
  check (status <> 'uploaded' or (sha256 is not null and uploaded_at is not null)),
  check (status in ('missing', 'requested') or missing_reason is null)
);
create index documents_person on documents (country_id, person_id, created_at, id);
create index documents_household on documents (country_id, household_id, created_at, id);
-- One missing/requested slot per person and type; an upload reuses it.
create unique index documents_open_slot on documents (person_id, document_type_id) where status in ('missing', 'requested');

-- ---- medical needs (one row per person)
create table medical_needs (
  id uuid primary key default gen_random_uuid(),
  country_id uuid not null references countries (id),
  person_id uuid not null unique references persons (id),
  conditions text[] not null default '{}',
  diagnosis text,
  treatment text check (treatment in ('yes', 'no', 'interrupted', 'waiting')),
  urgency text check (urgency in ('routine', 'ongoing', 'urgent', 'critical')),
  mobility text,
  evacuated boolean not null default false,
  -- Money: minor units plus the currency, both or neither.
  monthly_cost_minor bigint check (monthly_cost_minor >= 0),
  monthly_cost_currency char(3) references currencies (code),
  details jsonb,
  created_by uuid default app.setting_uuid('app.user_id'),
  created_at timestamptz not null default now(),
  check ((monthly_cost_minor is null) = (monthly_cost_currency is null))
);
create index medical_needs_country on medical_needs (country_id, person_id);

-- RLS: the country scope AND, for medical rows, app.can_medical. No owner_read policy: no definer function may read these rows.
alter table documents enable row level security;
alter table documents force row level security;
create policy country_scope on documents for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])) and (area = 'general' or app.can_medical(country_id)))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])) and (area = 'general' or app.can_medical(country_id)));

alter table medical_needs enable row level security;
alter table medical_needs force row level security;
create policy country_scope on medical_needs for all to app_api
  using (country_id = any (((select app.staff_country_ids())::uuid[])) and app.can_medical(country_id))
  with check (country_id = any (((select app.staff_country_ids())::uuid[])) and app.can_medical(country_id));

revoke all on documents, medical_needs from app_worker, app_hooks, app_migrator, app_public;
grant select, insert, update on documents, medical_needs to app_api;

select app.attach_audit('document_types');
select app.attach_audit('upload_field_defaults');
-- The audit log is readable without `medical`: it must not say what kind of document a row is.
select app.attach_audit('documents', array['document_type_id', 'area', 's3_key', 'sha256', 'missing_reason']);
select app.attach_audit('medical_needs', array['conditions', 'diagnosis', 'treatment', 'urgency', 'mobility', 'evacuated', 'monthly_cost_minor', 'monthly_cost_currency', 'details']);
