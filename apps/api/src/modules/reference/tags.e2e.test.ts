import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

describe('tags and program rules', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
  });
  afterAll(() => h?.stop());
  const admin = async () => h.login(await h.newUser([[gz, 'system_admin']]));

  const family = async () => {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code, address, housing)
       values ($1,'active','single_mother','staff','ar',$2,'{"governorate":"gaza"}','{"type":"tent"}') returning id`, [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const [p] = await h.admin<{ id: string }>(
      `insert into persons (country_id, household_id, role_in_household, name_en, dob, gender, marital_status) values ($1,$2,'head','Test Widow','1980-01-01','female','widowed') returning id`, [gz, hh!.id]);
    await h.admin(`insert into medical_needs (country_id, person_id, conditions, urgency) values ($1,$2,'{cancer}','urgent')`, [gz, p!.id]);
    return { householdId: hh!.id, personId: p!.id };
  };

  it('seed has 7 tags', async () => {
    const r = await h.get('/api/tags', await admin()).expect(200);
    expect(r.body.map((t: { nameEn: string }) => t.nameEn)).toEqual(['Widow', 'Widower', 'Amputee', 'New Medical Evacuee', 'Medical Case', 'Cancer Patient', 'Orphan']);
  });

  it('saving rules is audited', async () => {
    const a = await admin();
    const key = `t_${randomUUID().slice(0, 8)}`;
    const c = await h.post('/api/tags', a, { key, nameEn: 'Elder', nameAr: 'مسن', rules: [{ field: 'ageYears', op: 'more_than', value: 64 }] }).expect(201);
    const rules = [{ field: 'ageYears', op: 'more_than', value: 69 }];
    const p = await h.patch(`/api/tags/${c.body.id}`, a, { rules }).expect(200);
    expect(p.body.rules).toEqual(rules);
    const audit = await h.admin<{ context: { rules: unknown } }>(`select context from audit_log where action = 'tag_rules_saved' and context ->> 'tagId' = $1 order by id`, [c.body.id]);
    expect(audit.map((x) => x.context.rules)).toEqual([[{ field: 'ageYears', op: 'more_than', value: 64 }], rules]);
    expect(await h.admin(`select 1 from audit_log where table_name = 'tags' and row_id = $1 and action = 'UPDATE'`, [c.body.id])).toHaveLength(1);
    await h.post('/api/tags', a, { key, nameEn: 'Again', nameAr: 'مرة', rules: [] }).expect(409);
    // an operator tags may not use, and an unknown field, are refused
    await h.patch(`/api/tags/${c.body.id}`, a, { rules: [{ field: 'marital', op: 'is_one_of', value: ['widowed'] }] }).expect(422);
    await h.patch(`/api/tags/${c.body.id}`, a, { rules: [{ field: 'nope', op: 'is', value: 'x' }] }).expect(422);
    await h.patch(`/api/tags/${randomUUID()}`, a, { active: false }).expect(404);
    await h.patch(`/api/tags/${c.body.id}`, a, { active: false }).expect(200);
  });

  it('tag rule using medical.urgency makes form-settings refuse required:false on it with form_question_locked', async () => {
    const a = await admin();
    await h.admin(`delete from form_versions where country_id = $1`, [gz]);
    const optional = { overrides: { 'medical.urgency': { required: false } } };
    // not used by any rule yet: allowed (then discarded)
    await h.put(`/api/form-settings/${gz}/draft`, a, optional).expect(200);
    await h.del(`/api/form-settings/${gz}/draft`, a).expect(200);
    const key = `u_${randomUUID().slice(0, 8)}`;
    const t = await h.post('/api/tags', a, { key, nameEn: 'Urgent', nameAr: 'عاجل', rules: [{ field: 'urgency', op: 'is', value: 'critical' }] }).expect(201);
    const r = await h.put(`/api/form-settings/${gz}/draft`, a, optional).expect(400);
    expect(r.body.error).toBe('form_question_locked');
    expect(r.body.params.question).toContain('Urgency');
    const g = await h.get(`/api/form-settings/${gz}`, a).expect(200);
    expect(g.body.usedBy['medical.urgency']).toContainEqual({ kind: 'tag', nameEn: 'Urgent', nameAr: 'عاجل' });
    // a used question that is optional by default (marital status) stays editable, with its reason listed
    await h.put(`/api/form-settings/${gz}/draft`, a, { overrides: { 'member.maritalStatus': { required: false } } }).expect(200);
    expect(g.body.usedBy['member.maritalStatus']).toContainEqual({ kind: 'tag', nameEn: 'Widow', nameAr: 'أرملة' });
    await h.patch(`/api/tags/${t.body.id}`, a, { active: false }).expect(200);
    // C9: with urgency optional in a published form, a rule may not start using it
    await h.put(`/api/form-settings/${gz}/draft`, a, optional).expect(200);
    await h.post(`/api/form-settings/${gz}/publish`, a, {}).expect(200);
    const refused = await h.patch(`/api/tags/${t.body.id}`, a, { rules: [{ field: 'urgency', op: 'is', value: 'urgent' }] }).expect(400);
    expect(refused.body.error).toBe('form_question_locked');
    // re-activating the tag would put its stored urgency rule back in force: refused the same way
    const react = await h.patch(`/api/tags/${t.body.id}`, a, { active: true }).expect(400);
    expect(react.body.error).toBe('form_question_locked');
    expect((await h.admin<{ active: boolean }>(`select active from tags where id = $1`, [t.body.id]))[0]!.active).toBe(false);
    await h.admin(`delete from form_versions where country_id = $1`, [gz]);
  });

  it('program rules test returns per-condition results', async () => {
    const a = await admin();
    const [prog] = await h.admin<{ id: string }>(`insert into programs (code, name_en, name_ar) values ($1,'Rules prog','برنامج') returning id`, [`r_${randomUUID().slice(0, 8)}`]);
    const f = await family();
    expect((await h.get(`/api/programs/${prog!.id}/rules`, a).expect(200)).body).toEqual({ programId: prog!.id, rules: [], updatedAt: null });
    const rules = [
      { field: 'housing', op: 'is', value: 'tent' },
      { field: 'familyType', op: 'is_one_of', value: ['two_parents'] },
      { field: 'highestUrgency', op: 'is', value: 'urgent' },
    ];
    const saved = await h.put(`/api/programs/${prog!.id}/rules`, a, { rules }).expect(200);
    expect(saved.body.rules).toEqual(rules);
    expect(await h.admin(`select 1 from audit_log where action = 'program_rules_saved' and context ->> 'programId' = $1`, [prog!.id])).toHaveLength(1);
    const t = await h.post(`/api/programs/${prog!.id}/rules/test`, a, { householdId: f.householdId, rules }).expect(200);
    // without `medical` the urgency stays unknown: the answer is never sent to this user
    expect(t.body).toEqual({ ok: false, results: [{ cond: rules[0], met: true }, { cond: rules[1], met: false }, { cond: rules[2], met: 'unknown' }] });
    const medic = await h.newUser([[gz, 'system_admin']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [medic.id, gz]);
    const m = await h.post(`/api/programs/${prog!.id}/rules/test`, await h.login(medic), { householdId: f.householdId, rules }).expect(200);
    expect(m.body.results[2].met).toBe(true);
    // the medical reader matches condition terms trimmed and case-insensitively; hasCondition still holds
    const mt = await h.post('/api/tags/test', await h.login(medic), { personId: f.personId, rules: [
      { field: 'hasCondition', op: 'is', value: true }, { field: 'conditions', op: 'includes', value: ' Cancer ' }, { field: 'conditions', op: 'includes', value: 'amputee' }] }).expect(200);
    expect(mt.body.results.map((x: { met: unknown }) => x.met)).toEqual([true, true, false]);
    // tag test on a person: medical facts likewise
    const tt = await h.post('/api/tags/test', a, { personId: f.personId, rules: [{ field: 'sex', op: 'is', value: 'female' }, { field: 'conditions', op: 'includes', value: 'cancer' }] }).expect(200);
    expect(tt.body.results.map((x: { met: unknown }) => x.met)).toEqual([true, 'unknown']);
    await h.post('/api/tags/test', a, { personId: randomUUID(), rules: [] }).expect(404);
    await h.post(`/api/programs/${prog!.id}/rules/test`, a, { householdId: randomUUID(), rules }).expect(404);
  });

  it('user without tags → 403', async () => {
    const v = await h.login(await h.newUser([[gz, 'view_only']]));
    await h.get('/api/tags', v).expect(403);
    await h.post('/api/tags', v, { key: 'x_forbidden', nameEn: 'X', nameAr: 'س', rules: [] }).expect(403);
    await h.get(`/api/programs/${randomUUID()}/rules`, v).expect(403);
  });
});
