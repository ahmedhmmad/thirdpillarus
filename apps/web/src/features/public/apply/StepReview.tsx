import type { RefObject } from 'react';
import { memberName } from './model';
import { t, tt } from './strings';
import type { Draft, Lang } from './types';

/** Everything the family told us, each part with an Edit that returns to its step. The human check lives here, under the answers. */
export function StepReview({ lang, draft, goTo, turnstileHost, checking, checkFailed, notice, label }: {
  lang: Lang; draft: Draft; label: (id: string, today: string) => string; goTo: (step: number) => void; turnstileHost: RefObject<HTMLDivElement>; checking: boolean; checkFailed: boolean; notice: string | null;
}) {
  const s = tt(lang);
  const members = draft.members ?? [];
  const row = (label: string, value: string | undefined) => (value ? <div className="apl-row"><dt>{label}</dt><dd dir="auto">{value}</dd></div> : null);
  const sections: Array<[string, number, JSX.Element]> = [
    [t(lang, 'sectionHousehold'), 0, (
      <dl className="apl-dl">
        {row(label('familyType', t(lang, 'familyType')), draft.familyType ? s.ft[draft.familyType] : undefined)}
        {row(label('governorate', t(lang, 'governorate')), draft.governorate)}
        {row(label('area', t(lang, 'area')), draft.area)}
        {row(label('housing', t(lang, 'housing')), draft.housing ? s.housingOpt[draft.housing] : undefined)}
        {draft.housing === 'displaced' && draft.wouldRent !== undefined ? row(t(lang, 'wouldRent').replace(/ \([^)]*\)$/, ''), t(lang, draft.wouldRent ? 'yes' : 'no')) : null}
        {draft.otherParentStatus ? row(s.otherParent[draft.familyType === 'single_father' ? 'single_father' : 'single_mother'], s.parentStatus[draft.otherParentStatus]) : null}
      </dl>
    )],
    [t(lang, 'sectionPeople'), 1, (
      <ul className="apl-people">
        {members.map((m) => (
          <li key={m.key}>
            <strong dir="auto">{memberName(m)}</strong>
            <span>{[m.role ? s.roleOpt[m.role] : '', m.dob].filter(Boolean).join(' · ')}</span>
          </li>
        ))}
      </ul>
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
