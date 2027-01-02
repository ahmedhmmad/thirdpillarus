import { askedNow } from '@bms/shared/src/forms/intake-questions';
import { askedOnForm, publicFacts } from '@bms/shared/src/schemas/public-application';
import { AidSection, HealthSection } from './HealthAndAid';
import { newMember } from './model';
import { PersonCard } from './PersonCard';
import { Questions } from './Questions';
import { setFamily } from './StepHousehold';
import { complete, type StepInput } from './step';
import { t } from './strings';
import type { Member } from './types';

/** One block per person: the person filling in the form (the head), the other adults, the children. Then their health, and help from others. */
export function StepMembers(given: StepInput) {
  const p = complete(given);
  const { lang, draft, errors, update } = p;
  const members = draft.members ?? [];
  const facts = publicFacts(draft, p.form);
  const alone = draft.familyType === 'elderly';
  const childless = alone || draft.familyType === 'no_children';
  const kids = members.filter((m) => m.role === 'child');
  const card = (m: Member): JSX.Element => <PersonCard key={m.key} {...p} index={members.indexOf(m)} facts={facts.person(m.key)} />;
  const crossed = errors['answers.family.adultsInHome'];
  return (
    <>
      {errors.members ? <p className="apl-banner" role="alert" data-field="members" tabIndex={-1}>{t(lang, errors.members)}</p> : null}
      {crossed === 'adultsCount' ? (
        <section className="apl-card">
          <Questions {...p} list={askedNow('family', facts.family, 'home').filter((q) => q.id === 'adultsInHome')} facts={facts.family} answers={draft.answers?.family} at="answers.family" set={setFamily(p)} />
        </section>
      ) : null}
      {members.filter((m) => m.role !== 'child').map(card)}
      {alone ? null : <button type="button" className="apl-add" onClick={() => update({ members: [...members, newMember('other_adult')] })}>{t(lang, 'addPerson')}</button>}
      {childless ? null : (
        <section className="apl-card" aria-labelledby="apl-h-kids">
          <h2 id="apl-h-kids" className="apl-h2">{t(lang, 'childrenTitle')}</h2>
          <Questions {...p} list={askedNow('family', facts.family, 'children').filter((q) => askedOnForm(draft, q.id))} facts={facts.family} answers={draft.answers?.family} at="answers.family" set={setFamily(p)} />
        </section>
      )}
      {kids.map(card)}
      {childless ? null : <button type="button" className="apl-add" onClick={() => update({ members: [...members, newMember('child')] })}>{t(lang, 'addChild')}</button>}
      <HealthSection {...p} />
      <AidSection {...p} />
    </>
  );
}
