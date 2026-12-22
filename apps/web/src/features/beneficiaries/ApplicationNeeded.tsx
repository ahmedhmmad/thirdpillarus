import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { Notice } from '../../ui/Field';
import { TextInput } from '../../ui/inputs';
import { reviewErrorKey } from '../review/review-model';
import { EField } from './errors';
import { nameOf, type Household } from './types';

/** "Application needed": staff say that a person of this family needs their own application. The system never guesses it from age. */
export function ApplicationNeeded({ household, countryId }: { household: Household; countryId: string }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [personId, setPersonId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ kind: 'ok' | 'error'; key: string } | null>(null);
  const people = household.members.filter((m) => m.roleInHousehold !== 'head' && !m.deceased);
  if (people.length === 0) return null;
  const submit = async () => {
    setBusy(true);
    setResult(null);
    try {
      await api(`/api/households/${encodeURIComponent(household.id)}/application-needed`, { headers: { 'x-country-id': countryId }, json: { personId, ...(note.trim() ? { note: note.trim() } : {}) } });
      setPersonId('');
      setNote('');
      setResult({ kind: 'ok', key: 'review.applicationAdd.added' });
      void qc.invalidateQueries({ queryKey: ['review'] });
    } catch (e) {
      setResult({ kind: 'error', key: reviewErrorKey(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card" noValidate aria-label={t('review.applicationAdd.title')} onSubmit={(e) => { e.preventDefault(); if (personId && !busy) void submit(); }}>
      <h3>{t('review.applicationAdd.title')}</h3>
      <p className="hh-muted">{t('review.applicationAdd.help')}</p>
      <div className="grid">
        <EField id="an-person" label={t('review.applicationAdd.person')}>
          {(i, a) => (
            <select id={i} {...a} value={personId} onChange={(e) => setPersonId(e.target.value)}>
              <option value="">{t('intake.choose')}</option>
              {people.map((m) => <option key={m.id} value={m.id}>{nameOf(m, i18n.language)}</option>)}
            </select>
          )}
        </EField>
        <EField id="an-note" label={t('review.applicationAdd.note')}>{(i, a) => <TextInput id={i} {...a} maxLength={500} value={note} onValueChange={setNote} />}</EField>
      </div>
      {result && <Notice kind={result.kind}>{t(result.key)}</Notice>}
      <div className="hh-actions"><button type="submit" disabled={!personId || busy}>{t('review.applicationAdd.add')}</button></div>
    </form>
  );
}
