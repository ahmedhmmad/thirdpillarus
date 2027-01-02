import type { RefObject } from 'react';
import { askedNow, choiceLabel, type IntakeBlock } from '@bms/shared/src/forms/intake-questions';
import { askedOnForm, inCare, publicFacts } from '@bms/shared/src/schemas/public-application';
import { fieldLabel, personLabel } from './model';
import type { StepProps } from './step';
import { t, tt } from './strings';

/** What the family told us, each part with an Edit that returns to its step. The human check lives here, under the answers. */
export function StepReview({ lang, draft, form, medical, files, goTo, turnstileHost, checking, checkFailed, notice, label }: StepProps & {
  goTo: (step: number) => void; turnstileHost: RefObject<HTMLDivElement>; checking: boolean; checkFailed: boolean; notice: string | null;
}) {
  const s = tt(lang);
  const members = draft.members ?? [];
  const facts = publicFacts(draft, form).family;
  const row = (name: string, value: string | undefined) => (value ? <div key={name} className="apl-row"><dt>{name}</dt><dd dir="auto">{value}</dd></div> : null);
  const answered = (...blocks: IntakeBlock[]) => blocks.flatMap((b) => askedNow('family', facts, b)).filter((q) => q.type !== 'file' && askedOnForm(draft, q.id)).map((q) => {
    const a = draft.answers?.family?.[q.id];
    return typeof a === 'string' && a.trim() ? row(q.label[lang], q.type === 'choice' ? choiceLabel(q.id, a, lang) : a) : null;
  });
  const toSend = Object.keys(files).filter((k) => draft.documents?.some((d) => `${d.personKey}.${d.question}` === k && d.state === 'file'));
  const sections: Array<[string, number, JSX.Element]> = [
    [t(lang, 'sectionHousehold'), 0, (
      <dl className="apl-dl">
        {row(label('familyType', t(lang, 'familyType')), draft.familyType ? s.ft[draft.familyType] : undefined)}
        {answered('home')}
        {row(label('governorate', t(lang, 'governorate')), draft.governorate)}
        {row(label('area', t(lang, 'area')), draft.area)}
        {row(label('housing', t(lang, 'housing')), draft.housing ? s.housingOpt[draft.housing] : undefined)}
        {answered('address', 'housing')}
        {draft.otherParentStatus && facts.familyType?.toString().startsWith('single') ? row(s.otherParent[draft.familyType === 'single_father' ? 'single_father' : 'single_mother'], s.parentStatus[draft.otherParentStatus]) : null}
        {answered('father')}
        {inCare(draft) ? (
          <>
            {draft.familyType === 'kin' ? row(s.care.relationship, draft.caretaker?.relationship) : row(s.care.description, draft.caretaker?.description)}
            {row(s.otherParent.single_mother, draft.caretaker?.fatherStatus && s.parentStatus[draft.caretaker.fatherStatus])}
            {row(s.otherParent.single_father, draft.caretaker?.motherStatus && s.parentStatus[draft.caretaker.motherStatus])}
            {row(s.care.careSince, draft.caretaker?.careSince)}
            {row(s.care.expectedLength, draft.caretaker?.expectedLength && s.careLength[draft.caretaker.expectedLength])}
            {answered('care')}
          </>
        ) : null}
      </dl>
    )],
    [t(lang, 'sectionPeople'), 1, (
      <>
        <ul className="apl-people">
          {members.map((m) => (
            <li key={m.key}>
              <strong dir="auto">{personLabel(draft, m, lang)}</strong>
              <span>{[m.role === 'head' ? t(lang, 'head') : m.relation ? s.relation[m.relation] : '', m.dob].filter(Boolean).join(' · ')}</span>
            </li>
          ))}
        </ul>
        <dl className="apl-dl">
          {answered('children', 'medical')}
          {facts.medicalNeed === 'yes' ? row(t(lang, 'medicalWhoLabel'), members.filter((m) => medical.some((x) => x.personKey === m.key)).map((m) => personLabel(draft, m, lang)).join(' · ')) : null}
          {answered('aid')}
          {facts.aidReceived === 'yes' ? (draft.answers?.aid ?? []).map((a, i) => row(t(lang, 'aidEntry', { n: i + 1 }), typeof a.organisation === 'string' ? a.organisation : undefined)) : null}
          {toSend.length > 0 ? (
            <div className="apl-row"><dt>{t(lang, 'filesToSend')}</dt>{toSend.map((k) => <dd key={k} dir="auto">{fieldLabel(`documents.${k}`, draft, lang, label)}</dd>)}</div>
          ) : null}
        </dl>
      </>
    )],
    [t(lang, 'sectionContact'), 2, (
      <dl className="apl-dl">
        {row(label('phone', t(lang, 'phone')), draft.phone)}
        {row(label('email', t(lang, 'email')), draft.email)}
      </dl>
    )],
  ];
  return (
    <>
      <p className="apl-note">{t(lang, 'reviewHelp')}</p>
      {sections.map(([title, step, body]) => (
        <section key={title} className="apl-card" aria-label={title}>
          <div className="apl-card-head">
            <h2 className="apl-h2">{title}</h2>
            <button type="button" className="apl-link" onClick={() => goTo(step)}>{t(lang, 'edit')}</button>
          </div>
          {body}
        </section>
      ))}
      <div ref={turnstileHost} className="apl-turnstile" />
      {checking ? <p className="apl-note" role="status">{t(lang, 'humanCheck')}</p> : null}
      {checkFailed ? <p className="apl-banner" role="alert">{t(lang, 'humanFailed')}</p> : null}
      {notice ? <p className="apl-banner" role="alert">{notice}</p> : null}
    </>
  );
}
