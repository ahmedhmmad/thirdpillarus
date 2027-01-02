-- The 19 programs of the Egypt programs specification (2026-12-30), active in Egypt, amounts in US dollars paid in Egyptian pounds.
--   * A program whose code already exists is left exactly as it is, with its settings and rules.
--   * No schedule is made: a schedule needs a location, which only the office knows. Until one is saved, nothing is created automatically.
--   * Fund sources are provisional (the specification leaves them "to confirm"): Zakat only for monthly rent, as in the mockup, and Zakat
--     and Sadaqah for the rest. They are ordinary program settings and can be changed on the program's page.
--   * The rules only suggest: each match opens an item in Needs review.
-- Recovery: archive a program on its page. The rows are ordinary data.

create table app.seed_0123 (
  n int, code text, name_en text, name_ar text, public_en text, public_ar text, category text, colour text, aid_unit text, aid_kind text,
  children boolean, any_member boolean, cash_details boolean,
  frequency text, amount bigint, options bigint[], slots int, all_year boolean, fund text, rules jsonb
);

insert into app.seed_0123 values
  (1, 'gca', 'General Cash Assistance', 'مساعدة نقدية عامة', null, null, 'cash', 'green', 'household', 'cash', false, false, true,
    'one_time', null, '{10000,12500,15000,20000}', null, false, 'zakat_and_sadaqah', '[]'),
  (2, 'gca_w', 'General Cash Assistance – Widows', 'مساعدة نقدية عامة – الأرامل', 'General Cash Assistance', 'مساعدة نقدية عامة', 'cash', 'plum', 'household', 'cash', false, false, false,
    'one_time', null, '{10000,12500,15000,20000}', null, false, 'zakat_and_sadaqah', '[{"field":"tags","op":"includes","value":"widow"}]'),
  (3, 'gca_c', 'General Cash Assistance – Cancer Patients', 'مساعدة نقدية عامة – مرضى السرطان', 'General Cash Assistance', 'مساعدة نقدية عامة', 'cash', 'rose', 'household', 'cash', false, false, false,
    'one_time', null, '{10000,12500,15000,20000}', null, false, 'zakat_and_sadaqah', '[{"field":"tags","op":"includes","value":"cancer_patient"}]'),
  (4, 'gca_e', 'General Cash Assistance – New Medical Evacuees', 'مساعدة نقدية عامة – المُجلَون طبيًا حديثًا', 'General Cash Assistance', 'مساعدة نقدية عامة', 'cash', 'blue', 'household', 'cash', false, false, false,
    'one_time', null, '{10000,12500,15000,20000}', null, false, 'zakat_and_sadaqah', '[{"field":"tags","op":"includes","value":"new_medical_evacuee"}]'),
  (5, 'gca_m', 'General Cash Assistance – Medical Cases', 'مساعدة نقدية عامة – الحالات الطبية', 'General Cash Assistance', 'مساعدة نقدية عامة', 'cash', 'navy', 'household', 'cash', false, false, false,
    'one_time', null, '{10000,12500,15000,20000}', null, false, 'zakat_and_sadaqah', '[{"field":"tags","op":"includes","value":"medical_case"}]'),
  (6, 'gca_a', 'General Cash Assistance – Amputees', 'مساعدة نقدية عامة – مبتورو الأطراف', 'General Cash Assistance', 'مساعدة نقدية عامة', 'cash', 'amber', 'household', 'cash', false, false, false,
    'one_time', null, '{10000,12500,15000,20000}', null, false, 'zakat_and_sadaqah', '[{"field":"tags","op":"includes","value":"amputee"}]'),
  (7, 'med', 'Medical Fund', 'الصندوق الطبي', 'General support', 'دعم عام', 'medical', 'rose', 'household', 'cash', false, false, false,
    'one_time', null, null, null, false, 'zakat_and_sadaqah',
    '[{"field":"anyCondition","op":"is","value":true},{"field":"highestUrgency","op":"is_one_of","value":["urgent","critical"]}]'),
  (8, 'hs_rent', 'Housing Support – Rent & Monthly Cash', 'دعم السكن – الإيجار والنقد الشهري', null, null, 'housing', 'navy', 'household', 'cash', false, false, false,
    'monthly', 25000, null, null, true, 'zakat_only', '[{"field":"needsRent","op":"is","value":true},{"field":"enrolments","op":"does_not_include","value":"self"}]'),
  (9, 'hs_furn', 'Housing Support – Furnishing', 'دعم السكن – التأثيث', null, null, 'housing', 'amber', 'household', 'other_aid', false, false, false,
    'one_time', 100000, null, null, false, 'zakat_and_sadaqah', '[]'),
  (10, 'orph', 'Orphan Sponsorship', 'كفالة الأيتام', null, null, 'sponsorship', 'teal', 'person', 'cash', true, false, false,
    'monthly_or_quarterly', 5000, null, 260, true, 'zakat_and_sadaqah', '[{"field":"tags","op":"includes","value":"orphan"},{"field":"enrolments","op":"does_not_include","value":"self"}]'),
  (11, 'stud', 'Student Sponsorship – Third Pillar Academy (Cairo)', 'كفالة الطلاب – أكاديمية ثيرد بيلر (القاهرة)', null, null, 'sponsorship', 'blue', 'person', 'cash', true, true, false,
    'monthly', 3000, null, 300, true, 'zakat_and_sadaqah', '[]'),
  (12, 'fam', 'Family Sponsorship', 'كفالة الأسر', null, null, 'sponsorship', 'plum', 'household', 'cash', false, false, false,
    'monthly', 15000, null, null, true, 'zakat_and_sadaqah', '[]'),
  (13, 'cl_o', 'Clothing Distribution – Orphans', 'توزيع الملابس – الأيتام', null, null, 'events', 'teal', 'household', 'clothing_voucher', false, false, false,
    'one_time', 5000, null, null, false, 'zakat_and_sadaqah', '[]'),
  (14, 'cl_g', 'Clothing Distribution – General', 'توزيع الملابس – عام', null, null, 'events', 'slate', 'household', 'clothing_voucher', false, false, false,
    'one_time', 5000, null, null, false, 'zakat_and_sadaqah', '[]'),
  (15, 'ev_og', 'Special Event – Orphans – General', 'فعالية خاصة – الأيتام – عام', null, null, 'events', 'plum', 'household', 'other_aid', false, false, false,
    'one_time', null, null, null, false, 'zakat_and_sadaqah', '[]'),
  (16, 'ev_om', 'Special Event – Orphans – Meals', 'فعالية خاصة – الأيتام – وجبات', null, null, 'events', 'amber', 'household', 'other_aid', false, false, false,
    'one_time', null, null, null, false, 'zakat_and_sadaqah', '[]'),
  (17, 'ow', 'Orphan Wellness Support', 'دعم رفاه الأيتام', null, null, 'events', 'green', 'household', 'other_aid', false, false, false,
    'one_time', null, null, null, false, 'zakat_and_sadaqah', '[{"field":"tags","op":"includes","value":"orphan"}]'),
  (18, 'meals', 'Meals for Event/Distribution – General', 'وجبات للفعاليات والتوزيعات – عام', null, null, 'events', 'slate', 'household', 'other_aid', false, false, false,
    'one_time', null, null, null, false, 'zakat_and_sadaqah', '[]'),
  (19, 'quran', 'Quran Program – Gifts (Cash)', 'برنامج القرآن – هدايا (نقدية)', null, null, 'events', 'green', 'household', 'cash', false, false, false,
    'one_time', null, null, null, false, 'zakat_and_sadaqah', '[]');

-- one after the other in created_at, so a list in order of creation follows the specification
with made as (
  insert into programs (code, name_ar, name_en, public_name_ar, public_name_en, status, one_off, choose_children, choose_any_member, extra_cash_details,
                        category, label_colour, aid_unit, aid_kind, created_at)
  select s.code, s.name_ar, s.name_en, s.public_ar, s.public_en, 'active', s.frequency = 'one_time', s.children, s.any_member, s.cash_details,
         s.category, s.colour, s.aid_unit, s.aid_kind, now() + s.n * interval '1 millisecond'
  from app.seed_0123 s order by s.n
  on conflict (code) do nothing
  returning code
)
delete from app.seed_0123 s where not exists (select 1 from made m where m.code = s.code);

create policy tmp_0123 on program_countries for insert to app_owner with check (true);
insert into program_countries (program_id, country_id, frequency, amount_minor, amount_options, currency, slots, start_month, end_month, fund_rule, pay_local)
select p.id, c.id, s.frequency, s.amount, s.options, case when s.amount is not null or s.options is not null then 'USD' end, s.slots,
       case when s.all_year then 1 end, case when s.all_year then 12 end, s.fund, true
from app.seed_0123 s join programs p on p.code = s.code join countries c on c.code = 'EG';
drop policy tmp_0123 on program_countries;

-- "self": the program itself, known only now
insert into program_rules (program_id, rules)
select p.id, replace(s.rules::text, '"self"', to_jsonb(p.id::text)::text)::jsonb
from app.seed_0123 s join programs p on p.code = s.code where jsonb_array_length(s.rules) > 0;

drop table app.seed_0123;
