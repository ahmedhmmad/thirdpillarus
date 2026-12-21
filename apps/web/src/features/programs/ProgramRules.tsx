import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { Condition, ProgramRules as ProgramRulesData, RuleTestResult, Tag } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor } from '../../api/hooks';
import { apiErrorText } from '../../api/error-text';
import { Notice } from '../../ui/Field';
import { hasPermission, useMe } from '../auth/me';
import { RuleEditor, type Met } from '../tags/RuleEditor';
import { FamilySelect, useTestCountry } from '../tags/Subject';
import { toRules } from '../tags/rules-model';
import '../tags/tags.css';

interface ProgramRef { id: string; nameAr: string; nameEn: string }

/** "Rules to suggest families in programs" (EligibilityRules.dc.html): the conditions, a test against one family, and Save (logged). */
export function ProgramRules({ programs, readOnly = false }: { programs: ProgramRef[]; readOnly?: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const me = useMe().data;
  const qc = useQueryClient();
  const [programId, setProgramId] = useState('');
  // Nothing is chosen at first: the rules (and the tag list) load only once a program is picked, so the page's cold load stays small.
  const id = programs.find((p) => p.id === programId)?.id ?? '';
  const loaded = useQuery({ queryKey: ['program-rules', id], queryFn: () => api<ProgramRulesData>(`/api/programs/${id}/rules`), enabled: id !== '', retry: false });
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/api/tags'), enabled: id !== '' && hasPermission(me, 'tags'), retry: false });
  const [draft, setDraft] = useState<Condition[] | null>(null);
  const [family, setFamily] = useState('');
  const [result, setResult] = useState<RuleTestResult | null>(null);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const countryId = useTestCountry();
  const conds = draft ?? (loaded.data?.rules as Condition[] | undefined) ?? [];

  useEffect(() => { setDraft(null); setResult(null); setNote(null); }, [id]);

  const checked = () => {
    const r = toRules('household', conds);
    if (r.badIndex !== null) { setNote({ kind: 'error', text: t('ruleEditor.valueMissing', { n: r.badIndex + 1 }) }); return null; }
    return r.rules;
  };
  const save = useMutation({
    mutationFn: (rules: Condition[]) => api<ProgramRulesData>(`/api/programs/${id}/rules`, { method: 'PUT', json: { rules } }),
    onSuccess: async () => { setDraft(null); setNote({ kind: 'ok', text: t('programs.rules.saved') }); await qc.invalidateQueries({ queryKey: ['program-rules', id] }); },
    onError: (e) => setNote({ kind: 'error', text: apiErrorText(e, t) }),
  });
  const test = useMutation({
    mutationFn: (p: { householdId: string; rules: Condition[] }) => api<RuleTestResult>(`/api/programs/${id}/rules/test`, { json: p }),
    onSuccess: setResult,
    onError: (e) => setNote({ kind: 'error', text: apiErrorText(e, t) }),
  });
  const runTest = (householdId: string) => { const rules = checked(); if (rules && householdId) { setNote(null); test.mutate({ householdId, rules }); } };
  const edit = (next: Condition[]) => { setDraft(next); setResult(null); setNote(null); };

  const results: Met[] | undefined = result ? result.results.map((x) => x.met) : undefined;
  return (
    <section className="card tg-card" aria-labelledby="pr-h">
      <div className="tg-card-head">
        <h2 id="pr-h">{t('programs.rules.title')}</h2>
        <span className="tg-note">{t(readOnly ? 'programs.rules.introViewOnly' : 'programs.rules.intro')}</span>
      </div>
      <label className="field"><span className="label">{t('programs.rules.program')}</span>
        <select value={id} onChange={(e) => setProgramId(e.target.value)}>
          <option value="">{t('programs.rules.choose')}</option>
          {programs.map((p) => <option key={p.id} value={p.id}>{nameFor(p, lang)}</option>)}
        </select>
      </label>
      {id === '' ? null : loaded.isError ? <Notice kind="error">{t('programs.rules.loadFailed')}</Notice> : (
        <div className="pr-layout">
          <div className="pr-main">
            {conds.length === 0 && <p className="tg-empty">{t('programs.rules.none')}</p>}
            <RuleEditor scope="household" idPrefix="pr-c" conds={conds} onChange={edit} results={results}
              tagChoices={(tags.data ?? []).map((x) => ({ value: x.key, label: lang === 'ar' ? x.nameAr : x.nameEn }))}
              programChoices={programs.map((p) => ({ value: p.id, label: nameFor(p, lang) }))} readOnly={readOnly} />
            {!readOnly && hasPermission(me, 'tags') && <Link className="pr-link" to="/tags">{t('programs.rules.editTags')}</Link>}
          </div>
          {!readOnly && <aside className="pr-aside">
            <section className="tg-test" data-ok={result ? String(result.ok) : undefined} aria-labelledby="pr-test-h">
              <h3 id="pr-test-h" className="tg-test-h">{t('programs.rules.testTitle')}</h3>
              {countryId ? (
                <>
                  <FamilySelect countryId={countryId} value={family} idPrefix="pr-t" onChange={(h) => { setFamily(h); setResult(null); runTest(h); }} />
                  {family !== '' && <button type="button" className="neutral compact" disabled={test.isPending} onClick={() => runTest(family)}>{t('tags.runTest')}</button>}
                </>
              ) : <p className="tg-unknown">{t('programs.rules.testNoCountry')}</p>}
              {result && <strong className="tg-result" role="status">{t(result.ok ? 'programs.rules.match' : 'programs.rules.noMatch')}</strong>}
              {results?.includes('unknown') && <span className="tg-unknown">{t('ruleEditor.unknownNote')}</span>}
            </section>
            <button type="button" className="primary tg-save" disabled={save.isPending || draft === null} onClick={() => { const r = checked(); if (r) save.mutate(r); }}>{t('programs.rules.save')}</button>
            {note && <Notice kind={note.kind}>{note.text}</Notice>}
          </aside>}
        </div>
      )}
    </section>
  );
}
