import { useTranslation } from 'react-i18next';
import type { IntakeFacts } from '@bms/shared';
import { TextInput } from '../../ui/inputs';
import { PillGroup } from '../../ui/PillGroup';
import { newPerson, removePerson, setChildRelation, type DocForm, type FormPatch, type IntakeForm, type PersonForm, type StatusForm } from './model';
import { Err, EField, PersonFields, StatusFields } from './PersonFields';
import { Questions } from './Questions';
import type { Badge } from './zakat';

interface Props {
  form: IntakeForm;
  onChange: (patch: FormPatch) => void;
  memberErrors: (key: string) => Record<string, string>;
  errors: Record<string, string>;
  badgeOf: (p: PersonForm) => Badge;
  others: Array<{ key: string; label: string }>;
  childTitle: (i: number) => string;
  facts: { family: IntakeFacts; person: (key: string) => IntakeFacts };
  /** By question id: the family's own answers and documents, and those of one person. */
  familyErrors: Record<string, string>;
  personErrors: (key: string) => Record<string, string>;
  onDoc: (id: string, d: DocForm) => void;
}

/** Section 4: the children, plus the other parent's or the caretaker's status where the family type needs it. */
export function Children({ form, onChange, memberErrors, errors, badgeOf, others, childTitle, facts, familyErrors, personErrors, onDoc }: Props) {
  const { t } = useTranslation();
  const type = form.familyType;
  const patchChild = (key: string, patch: Partial<PersonForm> | ((p: PersonForm) => Partial<PersonForm>)) =>
    onChange((f) => ({ children: f.children.map((c) => (c.key === key ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c)) }));
  const setCaretaker = (patch: Partial<IntakeForm['caretaker']>) => onChange((f) => ({ caretaker: { ...f.caretaker, ...patch } }));
  const father = (patch: Partial<StatusForm>) => onChange((f) => ({ father: { ...f.father, ...patch } }));
  const sayyid = (
    <PillGroup name="fa-sayyid" legend={t('intake.father.sayyid')} value={form.fatherSayyid} required err={errors.fatherSayyid}
      options={(['yes', 'no', 'unsure'] as const).map((v) => [v, t(`intake.tri.${v}`)] as const)} onChange={(v) => onChange({ fatherSayyid: v as IntakeForm['fatherSayyid'] })} />
  );
  const family = (block: 'children' | 'father' | 'care') => (
    <Questions scope="family" block={block} facts={facts.family} answers={form.answers} errors={familyErrors} owner={form.adults[0]?.key ?? ''} docs={form.adults[0]?.docs ?? {}}
      onAnswer={(id, v) => onChange((f) => ({ answers: { ...f.answers, [id]: v } }))} onDoc={onDoc} />
  );
  const childErrors = (i: number) => { const at = `children.${i}.`; return Object.fromEntries(Object.entries(errors).filter(([k]) => k.startsWith(at)).map(([k, v]) => [k.slice(at.length), v])); };
  /** Whose father a child can share: the family's, or that of a child described before. */
  const fathersKnown = (i: number) => [
    ...(type === 'single_mother' ? [{ key: 'family', label: t('field.intake.sameFatherFamily') }] : []),
    ...form.children.slice(0, i).filter((x) => facts.person(x.key).ownFather === 'ask').map((x) => ({ key: x.key, label: others.find((o) => o.key === x.key)?.label ?? x.key })),
  ];
  return (
    <>
      {family('children')}
      {(type === 'single_mother' || type === 'single_father') && (
        <div className="tile in-parent">
          <h3>{t(type === 'single_mother' ? 'intake.father.title' : 'intake.mother.title')}</h3>
          {type === 'single_mother' && sayyid}
          <StatusFields idp="fatherDetails" label={t('intake.father.status')} value={form.father} onChange={father} errors={errors} />
          {family('father')}
        </div>
      )}
      {(type === 'kin' || type === 'nonkin') && (
        <div className="tile in-parent">
          <h3>{t('intake.caretaker.title')}</h3>
          {sayyid}
          <div className="grid">
            {type === 'kin' && (
              <EField id="ct-rel" label={t('intake.caretaker.relationship')} err={errors['caretaker.relationship']} required>
                {(id, a) => <TextInput id={id} {...a} value={form.caretaker.relationship} onValueChange={(v) => setCaretaker({ relationship: v })} />}
              </EField>
            )}
            <EField id="ct-since" label={t('intake.caretaker.careSince')} err={errors['caretaker.careSince']} required>
              {(id, a) => <input id={id} {...a} type="date" dir="ltr" value={form.caretaker.careSince} onChange={(e) => setCaretaker({ careSince: e.target.value })} />}
            </EField>
            <EField id="ct-len" label={t('intake.caretaker.expectedLength')} err={errors['caretaker.expectedLength']} required>
              {(id, a) => (
                <select id={id} {...a} value={form.caretaker.expectedLength} onChange={(e) => setCaretaker({ expectedLength: e.target.value as '' | 'temporary' | 'long_term' })}>
                  <option value="">{t('intake.choose')}</option>
                  <option value="temporary">{t('intake.caretaker.temporary')}</option>
                  <option value="long_term">{t('intake.caretaker.longTerm')}</option>
                </select>
              )}
            </EField>
            {type === 'nonkin' && (
              <EField id="ct-desc" label={t('intake.caretaker.description')} err={errors['caretaker.description']} required>
                {(id, a) => <TextInput id={id} {...a} value={form.caretaker.description} onValueChange={(v) => setCaretaker({ description: v })} />}
              </EField>
            )}
          </div>
          <StatusFields idp="caretaker.fatherStatus" label={t('intake.caretaker.fatherStatus')} value={form.father} onChange={father} errors={errors} />
          <StatusFields
            idp="caretaker.motherStatus"
            label={t('intake.caretaker.motherStatus')}
            value={form.caretaker.mother}
            onChange={(patch) => onChange((f) => ({ caretaker: { ...f.caretaker, mother: { ...f.caretaker.mother, ...patch } } }))}
            errors={errors}
          />
          {family('care')}
          {type === 'nonkin' && <p className="in-meta">{t('intake.caretaker.safeguarding')}</p>}
        </div>
      )}
      {form.children.length === 0 && <p className="in-meta">{t('intake.child.none')}</p>}
      {form.children.map((c, i) => (
        <PersonFields
          key={c.key}
          person={c}
          title={childTitle(i)}
          isChild
          isApplicant={false}
          familyType={type}
          genderLocked={false}
          errors={memberErrors(c.key)}
          badge={badgeOf(c)}
          others={others}
          facts={facts.person(c.key)}
          listErrors={personErrors(c.key)}
          childErrors={childErrors(i)}
          adults={form.adults}
          fathersKnown={fathersKnown(i)}
          onRelation={(relation) => onChange((f) => setChildRelation(f, c.key, relation))}
          onChange={(patch) => patchChild(c.key, patch)}
          onRemove={() => onChange((f) => removePerson(f, c.key))}
        />
      ))}
      <button type="button" className="in-add" onClick={() => onChange((f) => ({ children: [...f.children, newPerson('c')] }))}>{t('intake.child.add')}</button>
      <Err k={errors.children} />
    </>
  );
}
