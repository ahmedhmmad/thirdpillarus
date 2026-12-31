import { Choice, Field } from './fields';
import { headGenderFor, newMember, type Errors } from './model';
import { t, tt } from './strings';
import { MAX_NAME_PART, NAME_PARTS, ROLES, SCHOOLING, type Draft, type Lang, type Member, type Role } from './types';

/** One block per person; the first is the person filling in the form (the head). */
export function StepMembers({ lang, draft, errors, update, blur, label }: { lang: Lang; draft: Draft; errors: Errors; update: (p: Partial<Draft>) => void; blur: () => void; label: (id: string, today: string) => string }) {
  const s = tt(lang);
  const members = draft.members ?? [];
  const set = (i: number, patch: Partial<Member>): void => update({ members: members.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  const fixedGender = headGenderFor(draft.familyType);
  /** What the household type already says about a person's gender: the head of a single-mother family, the husband and wife of a two-parent one. */
  const fixed = (m: Member): 'male' | 'female' | undefined => (m.role === 'head' ? fixedGender : m.role === 'spouse' && draft.familyType === 'two_parents' ? 'female' : undefined);
  return (
    <>
      {errors.members ? <p className="apl-banner" role="alert">{t(lang, errors.members)}</p> : null}
      {members.map((m, i) => {
        const e = (f: string) => errors[`members.${i}.${f}`];
        const head = m.role === 'head';
        const roles = ROLES.filter((r) => r !== 'head' || head);
        return (
          <section key={m.key} className="apl-card" aria-labelledby={`apl-p-${i}`}>
            <h2 id={`apl-p-${i}`} className="apl-h2">{head ? t(lang, 'you') : t(lang, 'person', { n: i + 1 })}</h2>
            {head ? null : (
              <Field id={`role-${i}`} label={label('member.role', t(lang, 'role'))} lang={lang}>
                {(a) => (
                  <select {...a} value={m.role ?? 'child'} onChange={(ev) => { set(i, { role: ev.target.value as Role }); blur(); }}>
                    {roles.map((r) => <option key={r} value={r}>{s.roleOpt[r]}</option>)}
                  </select>
                )}
              </Field>
            )}
            <fieldset className="apl-name">
              <legend className="apl-label">{label('member.name', t(lang, 'fullName'))}</legend>
              {NAME_PARTS.map((p) => (
                <Field key={p} id={`name-${p}-${i}`} label={s.nameParts[p]} lang={lang} error={e(`nameParts.${p}`)}>
                  {(a) => <input {...a} type="text" autoComplete="off" value={m.nameParts?.[p] ?? ''} onChange={(ev) => set(i, { nameParts: { ...m.nameParts, [p]: ev.target.value } })} onBlur={blur} maxLength={MAX_NAME_PART} />}
                </Field>
              ))}
            </fieldset>
            <Field id={`dob-${i}`} label={label('member.dob', t(lang, 'dob'))} lang={lang} error={e('dob')}>
              {(a) => <input {...a} type="date" min="1900-01-01" value={m.dob ?? ''} onChange={(ev) => set(i, { dob: ev.target.value })} onBlur={blur} />}
            </Field>
            {fixed(m) ? null : (
              <Choice
                name={`gender-${i}`} legend={label('member.gender', t(lang, 'gender'))} lang={lang} error={e('gender')} value={m.gender}
                options={[{ value: 'female', label: t(lang, 'female') }, { value: 'male', label: t(lang, 'male') }]}
                onChange={(v) => { set(i, { gender: v as 'male' | 'female' }); blur(); }}
              />
            )}
            {m.role === 'child' ? (
              <Field id={`school-${i}`} label={label('member.schooling', t(lang, 'school'))} lang={lang} error={e('schooling')}>
                {(a) => (
                  <select {...a} value={m.schooling ?? ''} onChange={(ev) => { set(i, { schooling: (ev.target.value || undefined) as Member['schooling'] }); blur(); }}>
                    <option value="">{t(lang, 'choose')}</option>
                    {SCHOOLING.map((v) => <option key={v} value={v}>{s.schoolOpt[v]}</option>)}
                  </select>
                )}
              </Field>
            ) : null}
            {m.role !== 'child' ? (
              m.idLast4 && m.idNumber === undefined ? (
                <div className="apl-idkept">
                  <span dir="auto">{t(lang, 'idKept', { last4: m.idLast4 })}</span>
                  <button type="button" className="apl-link" onClick={() => set(i, { idNumber: '' })}>{t(lang, 'idChange')}</button>
                </div>
              ) : (
                <Field id={`id-${i}`} label={label('member.idNumber', t(lang, 'idNumber'))} lang={lang} error={e('idNumber')} help={t(lang, 'idHelp')}>
                  {(a) => <input {...a} type="text" inputMode="text" autoComplete="off" dir="ltr" value={m.idNumber ?? ''} onChange={(ev) => set(i, { idNumber: ev.target.value })} onBlur={blur} maxLength={40} />}
                </Field>
              )
            ) : null}
            {head ? null : (
              <button type="button" className="apl-link apl-remove" onClick={() => { update({ members: members.filter((_x, j) => j !== i) }); blur(); }}>{t(lang, 'remove')}</button>
            )}
          </section>
        );
      })}
      <button type="button" className="apl-add" onClick={() => { update({ members: [...members, newMember('child')] }); }}>{t(lang, 'addPerson')}</button>
    </>
  );
}
