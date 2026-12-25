-- The wakalah wording becomes data (owner's decision, 2026-12-25): it is edited as one draft, approved with a reference, and kept as
-- versions. Until now it was fixed in the web app's texts under the label v0.1.
--   * One text for every country, like the global zakat settings; no beneficiary data, so no country_id.
--   * The version in use is the one with the newest in_use_from. The row without one is the draft (at most one).
--   * The present text is seeded as v0.1, in use since the beginning and NOT approved: approved_by, approved_at and reference stay null.
--   * wakalah_authorizations.wording_version keeps pointing at the label the person accepted. It is no foreign key: older rows may hold
--     any label, and rows are never rewritten. The API checks the label when a wakalah is recorded.
--   * WAKALAH_TEXT_FIELDS in packages/shared/src/schemas/wakalah-wording.ts is the source of the field list below.
-- Recovery: forward fix only (add-only; nothing existing changes).

-- Every field is there and filled in, with the placeholders the forms put a name and a project in.
create function app.wakalah_text_ok(t jsonb) returns boolean
language sql immutable
set search_path = pg_catalog
as $$
  select jsonb_typeof(t) = 'object'
    and (select count(*) = 8 and bool_and(jsonb_typeof(e.value) = 'string' and btrim(e.value #>> '{}') <> ''
           and e.key in ('statement', 'introSelf', 'introGuardian', 'orphan', 'rent', 'school', 'other', 'outro')) from jsonb_each(t) e)
    and strpos(t ->> 'introSelf', '{name}') > 0 and strpos(t ->> 'introGuardian', '{name}') > 0 and strpos(t ->> 'other', '{project}') > 0
$$;

create table wakalah_wordings (
  id uuid primary key default gen_random_uuid(),
  -- given at approval (v1.0, v2.0, ...); null on the draft
  label text unique,
  text_en jsonb not null check (app.wakalah_text_ok(text_en)),
  text_ar jsonb not null check (app.wakalah_text_ok(text_ar)),
  -- who saved the draft last; every earlier save is in the audit log
  edited_by uuid references users (id),
  edited_at timestamptz not null default now(),
  -- null = the draft
  in_use_from timestamptz unique,
  approved_by uuid references users (id),
  approved_at timestamptz,
  -- the scholar or the fatwa
  reference text check (btrim(reference) <> ''),
  created_at timestamptz not null default now(),
  check ((label is null) = (in_use_from is null)),
  check ((approved_by is null) = (approved_at is null) and (approved_by is null) = (reference is null)),
  -- only the wording the system started with is in use without an approval
  check (label is not distinct from 'v0.1' or (in_use_from is null) = (approved_by is null))
);
create unique index wakalah_wordings_one_draft on wakalah_wordings ((true)) where in_use_from is null;

insert into wakalah_wordings (label, in_use_from, text_en, text_ar) values ('v0.1', '-infinity',
$t${
  "statement": "I appoint Third Pillar as my authorized agent (wakil) to take possession (qabd) of zakat funds on my behalf and on behalf of the minor children under my guardianship, across any eligible assistance programs. On receipt, ownership (tamlik) passes to me and my children. I authorize Third Pillar, as my agent, to hold these funds in trust (amanah) and spend them on my behalf on living, medical, housing and education needs, and I may ask for my unspent funds at any time.",
  "introSelf": "I, {name}, for myself, appoint Third Pillar as my agent (wakil) to receive zakat given to me. Its receipt counts as my receipt, and the money becomes my property. I authorize Third Pillar to hold this money in trust (amanah) and spend it on my behalf on:",
  "introGuardian": "I, {name}, for myself and as guardian of my minor children named above, appoint Third Pillar as my agent (wakil) to receive zakat given to me and to my minor children. Its receipt counts as our receipt, and the money becomes our property. I authorize Third Pillar to hold this money in trust (amanah) and spend it on my behalf on:",
  "orphan": "a monthly sponsorship stipend for my children",
  "rent": "rent paid directly to my landlord",
  "school": "school fees and supplies for my children",
  "other": "the project named in my file: {project}",
  "outro": "I may cancel this authorization at any time and receive any balance held for me."
}$t$::jsonb,
$t${
  "statement": "أوكّل مؤسسة الركيزة الثالثة وكيلًا عني في قبض أموال الزكاة نيابةً عني وعن أطفالي القاصرين الذين تحت ولايتي، في أي برامج مساعدة نستحقها. وعند وصولها تنتقل ملكيتها (تمليك) إليّ وإلى أطفالي. وأفوّض المؤسسة بصفتها وكيلة عني أن تحفظ هذه الأموال أمانةً وتصرفها نيابةً عني في نفقات المعيشة والعلاج والسكن والتعليم، ولي أن أطلب أموالي غير المصروفة في أي وقت.",
  "introSelf": "أنا الموقّع أدناه، {name}، أصالةً عن نفسي، أوكّل مؤسسة الركيزة الثالثة وكالةً شرعيةً في قبض ما يُدفع إليّ من أموال الزكاة، ويكون قبضها قبضاً عنّي تتمّ به ملكيّتي لها. وأُفوّضها في حفظ هذه الأموال أمانةً لديها، وصرفها نيابةً عنّي فيما يلي:",
  "introGuardian": "أنا الموقّع أدناه، {name}، أصالةً عن نفسي ووليّاً على أبنائي القُصّر المذكورين، أوكّل مؤسسة الركيزة الثالثة وكالةً شرعيةً في قبض ما يُدفع إليّ وإلى أبنائي القُصّر من أموال الزكاة، ويكون قبضها قبضاً عنّي وعنهم تتمّ به ملكيّتنا لها. وأُفوّضها في حفظ هذه الأموال أمانةً لديها، وصرفها نيابةً عنّي فيما يلي:",
  "orphan": "كفالة شهرية لأبنائي الأيتام",
  "rent": "دفع أجرة السكن مباشرةً إلى المالك",
  "school": "الرسوم والمستلزمات الدراسية لأبنائي",
  "other": "المشروع المحدّد في ملفّي: {project}",
  "outro": "ولي الحقّ في إلغاء هذه الوكالة في أيّ وقت، واستلام ما تبقّى من رصيدي المحفوظ لديها."
}$t$::jsonb);

-- A version that is or was in use never changes, and no row is deleted. Approving takes the draft as it was saved; the moment is the
-- server's, so the periods of use follow each other without a gap or an overlap.
create function app.wakalah_wording_guard() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'INSERT' then
    if new.in_use_from is not null then
      raise exception 'a wakalah wording starts as a draft' using errcode = '42501';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'wakalah wordings are never deleted' using errcode = '42501';
  end if;
  if old.in_use_from is not null then
    raise exception 'a wakalah wording that is or was in use is immutable' using errcode = '42501';
  end if;
  if new.in_use_from is not null then
    if (new.id, new.text_en, new.text_ar, new.edited_by, new.edited_at) is distinct from (old.id, old.text_en, old.text_ar, old.edited_by, old.edited_at) then
      raise exception 'approving does not change the wording: save the draft first' using errcode = '42501';
    end if;
    new.in_use_from := clock_timestamp();
    new.approved_at := new.in_use_from;
  end if;
  return new;
end $$;
create trigger wakalah_wording_guard before insert or update or delete on wakalah_wordings
  for each row execute function app.wakalah_wording_guard();
create trigger wakalah_wording_no_truncate before truncate on wakalah_wordings
  for each statement execute function app.zakat_immutable_guard();

-- May the session's user edit and approve the wording? A holder of zakat_settings in any country (Sharia Reviewer, System Admin).
create function app.can_edit_wakalah_wording() returns boolean
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $$
  select app.setting_uuid('app.user_id') is not null
    and exists (select 1 from public.countries c where app.staff_has_permission(app.setting_uuid('app.user_id'), c.id, 'zakat_settings'))
$$;
revoke all on function app.can_edit_wakalah_wording() from public;
grant execute on function app.can_edit_wakalah_wording() to app_api;

alter table wakalah_wordings enable row level security;
alter table wakalah_wordings force row level security;
-- Every staff session reads it: the intake form and the wakalah form show it.
create policy wording_read on wakalah_wordings for select to app_api using (true);
create policy wording_insert on wakalah_wordings for insert to app_api
  with check ((select app.can_edit_wakalah_wording()) and edited_by = app.setting_uuid('app.user_id'));
-- Nobody edits or approves in another person's name.
create policy wording_update on wakalah_wordings for update to app_api
  using ((select app.can_edit_wakalah_wording()))
  with check ((select app.can_edit_wakalah_wording())
    and case when in_use_from is null then edited_by else approved_by end = app.setting_uuid('app.user_id'));
create policy owner_read on wakalah_wordings for select to app_owner using (true);
revoke all on wakalah_wordings from public, app_worker, app_hooks, app_migrator, app_public;
grant select, insert, update on wakalah_wordings to app_api;

select app.attach_audit('wakalah_wordings');
