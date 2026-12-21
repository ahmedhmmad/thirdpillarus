import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Condition, ProgramRules, RuleTestResult, Tag } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { nameFor } from '../../api/hooks';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { nameOf } from '../beneficiaries/types';
import { RuleEditor, type Met } from './RuleEditor';
import { FamilySelect, useFamilyMembers, useTestCountry } from './Subject';
import { fieldOf, toRules } from './rules-model';
import './tags.css';

interface ProgramRow { id: string; code: string; nameAr: string; nameEn: string }

/** Tags (Tags.dc.html): a tab per tag with its count, the rules that add it, who uses it, and a test on one person. */
export function Tags() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const qc = useQueryClient();
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/api/tags') });
  const programs = useQuery({ queryKey: ['programs', 'rules-use'], queryFn: () => api<{ items: ProgramRow[] }>('/api/programs?limit=200'), retry: false });
  const progRules = useQueries({
    queries: (programs.data?.items ?? []).map((p) => ({ queryKey: ['program-rules', p.id], queryFn: () => api<ProgramRules>(`/api/programs/${p.id}/rules`), retry: false })),
  });

  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const list = tags.data ?? [];
  const tag = list.find((x) => x.key === pickedKey) ?? list[0];
  // What was typed since the last save, per tag; the saved rules show until a tag is edited.
  const [drafts, setDrafts] = useState<Record<string, Condition[]>>({});
  const conds = tag ? (drafts[tag.key] ?? (tag.rules as Condition[])) : [];
  const dirty = tag ? drafts[tag.key] !== undefined : false;
  const [creating, setCreating] = useState(false);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [results, setResults] = useState<Met[] | undefined>(undefined);
  const [testOk, setTestOk] = useState<boolean | null>(null);
  const [dateMissing, setDateMissing] = useState(false);

  useEffect(() => { setNote(null); setResults(undefined); setTestOk(null); setDateMissing(false); }, [tag?.key]);

  const nameOfTag = (x: Tag) => (lang === 'ar' ? x.nameAr : x.nameEn);
  const tagChoices = list.map((x) => ({ value: x.key, label: nameOfTag(x) }));
  const programChoices = (programs.data?.items ?? []).map((p) => ({ value: p.id, label: nameFor(p, lang) }));

  const save = useMutation({
    mutationFn: (p: { id: string; rules: Condition[] }) => api<Tag>(`/api/tags/${p.id}`, { method: 'PATCH', json: { rules: p.rules } }),
    onSuccess: async (saved) => {
      setDrafts((d) => { const n = { ...d }; delete n[saved.key]; return n; });
      setNote({ kind: 'ok', text: t('tags.saved') });
      await qc.invalidateQueries({ queryKey: ['tags'] });
    },
    onError: (e) => setNote({ kind: 'error', text: apiErrorText(e, t) }),
  });
  const toggle = useMutation({
    mutationFn: (p: { id: string; active: boolean }) => api<Tag>(`/api/tags/${p.id}`, { method: 'PATCH', json: { active: p.active } }),
    onSuccess: () => { setNote(null); return qc.invalidateQueries({ queryKey: ['tags'] }); },
    onError: (e) => setNote({ kind: 'error', text: apiErrorText(e, t) }),
  });

  const edit = (next: Condition[]) => { if (tag) { setDrafts((d) => ({ ...d, [tag.key]: next })); setResults(undefined); setTestOk(null); setDateMissing(false); setNote(null); } };
  const doSave = () => {
    if (!tag) return;
    const r = toRules('person', conds);
    if (r.badIndex !== null) { setNote({ kind: 'error', text: t('ruleEditor.valueMissing', { n: r.badIndex + 1 }) }); return; }
    save.mutate({ id: tag.id, rules: r.rules });
  };

  // Used by programs: the programs whose rules name this tag. Reading program rules needs `programs`; without it the screen says so.
  const programsDenied = programs.isError && programs.error instanceof ApiError && programs.error.status === 403;
  const rulesSettled = progRules.every((q) => !q.isPending);
  const rulesFailed = progRules.some((q) => q.isError) || (programs.isError && !programsDenied);
  const usedBy = !tag || !programs.data || !rulesSettled || rulesFailed ? null : programs.data.items.filter((_, i) => {
    const rules = progRules[i]?.data?.rules ?? [];
    return rules.some((c) => (c.field === 'tags' || c.field === 'headTags') && (Array.isArray(c.value) ? c.value.includes(tag.key) : c.value === tag.key));
  });

  const test = useTestPerson((r) => { setResults(r.results.map((x) => x.met)); setTestOk(r.ok); setDateMissing(r.evacuationDateMissing === true); }, (e) => setNote({ kind: 'error', text: apiErrorText(e, t) }));
  const runTest = (personId: string) => {
    const r = toRules('person', conds);
    if (r.badIndex !== null) { setNote({ kind: 'error', text: t('ruleEditor.valueMissing', { n: r.badIndex + 1 }) }); return; }
    test.mutate({ personId, rules: r.rules });
  };

  if (tags.isPending) return <p>{t('common.loading')}</p>;
  if (tags.isError) return <Notice kind="error">{apiErrorText(tags.error, t)}</Notice>;

  return (
    <section className="page tg-page">
      <PageHeader eyebrow={t('tags.eyebrow')} title={t('tags.title')}
        actions={<button type="button" className="primary" aria-expanded={creating} onClick={() => setCreating((v) => !v)}>{t('tags.newTag')}</button>} />
      <p className="tg-intro">{t('tags.intro')}</p>
      {creating && <NewTag onDone={(created) => { setCreating(false); setPickedKey(created.key); void qc.invalidateQueries({ queryKey: ['tags'] }); }} />}

      <nav aria-label={t('tags.tabs')} className="tg-tabs">
        {list.map((x) => (
          <button key={x.key} type="button" className="tg-tab" aria-pressed={x.key === tag?.key} data-inactive={x.active ? undefined : 'true'} onClick={() => setPickedKey(x.key)}>
            {nameOfTag(x)} <span className="tg-count">· {x.count}</span>
          </button>
        ))}
      </nav>

      {!tag ? <EmptyState>{t('tags.none')}</EmptyState> : (
        <div className="tg-layout">
          <div className="tg-main">
            <section className="card tg-card" aria-labelledby="tg-rules-h">
              <div className="tg-card-head">
                <h2 id="tg-rules-h">{t('tags.rulesTitle', { name: nameOfTag(tag) })}</h2>
                <span className="tg-note">{t(`tags.notes.${tag.key}`, { defaultValue: t('tags.noteDefault') })}</span>
              </div>
              {conds.length === 0 && <p className="tg-empty">{t('tags.noConditions')}</p>}
              <RuleEditor scope="person" idPrefix="tg-c" conds={conds} onChange={edit} results={results} tagChoices={tagChoices} programChoices={programChoices} />
              <label className="tg-check">
                <input type="checkbox" checked={tag.active} disabled={toggle.isPending} onChange={(e) => toggle.mutate({ id: tag.id, active: e.target.checked })} />
                <span>{t('tags.active')}</span>
              </label>
            </section>

            <section className="card tg-card tg-facts">
              <div className="tg-fact">
                <span className="tg-fact-h">{t('tags.usedBy')}</span>
                <span>
                  {programsDenied ? t('tags.usedByDenied')
                    : rulesFailed ? t('tags.usedByLoadFailed')
                    : usedBy === null ? t('common.loading')
                    : usedBy.length === 0 ? t('tags.usedByNone')
                    : usedBy.map((p) => nameFor(p, lang)).join(' · ')}
                </span>
              </div>
              <div className="tg-fact">
                <span className="tg-fact-h">{t('tags.recheck')}</span>
                <span>{t('tags.recheckText')}</span>
              </div>
            </section>
          </div>

          <aside className="tg-aside">
            <section className="tg-test" data-ok={testOk === null ? undefined : String(testOk)} aria-labelledby="tg-test-h">
              <h2 id="tg-test-h" className="tg-test-h">{t('tags.testTitle')}</h2>
              <PersonTest onPick={runTest} pending={test.isPending} />
              {testOk !== null && <strong className="tg-result" role="status">{t(testOk ? 'tags.wouldTag' : 'tags.wouldNotTag')}</strong>}
              {results?.includes('unknown') && <span className="tg-unknown">{t('ruleEditor.unknownNote')}</span>}
              {dateMissing && <Badge tone="warn">{t('beneficiaries.medical.evacuationMissing')}</Badge>}
              {dateMissing && <span className="tg-unknown">{t('tags.evacuationMissing')}</span>}
            </section>
            {testOk !== null && (
              <section className="card tg-card" aria-label={t('tags.testResults')}>
                <ul className="tg-results">
                  {conds.map((c, i) => (
                    <li key={i}><span>{lang === 'ar' ? fieldOf('person', c.field)?.labelAr : fieldOf('person', c.field)?.labelEn}</span><Badge tone={results?.[i] === true ? 'solid' : results?.[i] === 'unknown' ? 'warn' : 'danger'} compact>{t(results?.[i] === 'unknown' ? 'ruleEditor.unknown' : results?.[i] ? 'ruleEditor.met' : 'ruleEditor.notMet')}</Badge></li>
                  ))}
                </ul>
              </section>
            )}
            <button type="button" className="primary tg-save" disabled={save.isPending || !dirty} onClick={doSave}>{t('tags.save')}</button>
            {note && <Notice kind={note.kind}>{note.text}</Notice>}
          </aside>
        </div>
      )}
    </section>
  );
}

function useTestPerson(onOk: (r: RuleTestResult) => void, onErr: (e: unknown) => void) {
  return useMutation({
    mutationFn: (p: { personId: string; rules: Condition[] }) => api<RuleTestResult>('/api/tags/test', { method: 'POST', json: p }),
    onSuccess: onOk,
    onError: onErr,
  });
}

/** Pick a family, then one of its people; the test runs on the pick. */
function PersonTest({ onPick, pending }: { onPick: (personId: string) => void; pending: boolean }) {
  const { t, i18n } = useTranslation();
  const countryId = useTestCountry();
  const [family, setFamily] = useState('');
  const [person, setPerson] = useState('');
  const members = useFamilyMembers(countryId ?? '', family);
  if (!countryId) return <p className="tg-unknown">{t('tags.testNoCountry')}</p>;
  return (
    <>
      <FamilySelect countryId={countryId} value={family} idPrefix="tg-t" onChange={(id) => { setFamily(id); setPerson(''); }} />
      <select aria-label={t('tags.samplePerson')} value={person} disabled={family === '' || pending} onChange={(e) => { setPerson(e.target.value); if (e.target.value) onPick(e.target.value); }}>
        <option value="">{t('tags.choosePerson')}</option>
        {(members.data?.members ?? []).map((m) => <option key={m.id} value={m.id}>{nameOf(m, i18n.language)}</option>)}
      </select>
      {person !== '' && <button type="button" className="neutral compact" disabled={pending} onClick={() => onPick(person)}>{t('tags.runTest')}</button>}
    </>
  );
}

/** "+ New tag": a key and both names; its rules are added after, on its own tab. */
function NewTag({ onDone }: { onDone: (t: Tag) => void }) {
  const { t } = useTranslation();
  const [key, setKey] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [nameAr, setNameAr] = useState('');
  const create = useMutation({
    mutationFn: () => api<Tag>('/api/tags', { json: { key: key.trim(), nameEn: nameEn.trim(), nameAr: nameAr.trim(), rules: [], active: true } }),
    onSuccess: onDone,
  });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  return (
    <form className="card tg-card tg-new" onSubmit={submit}>
      <h2>{t('tags.newTag')}</h2>
      <div className="grid tg-grid">
        <label className="field"><span className="label">{t('tags.key')}</span><input dir="ltr" required pattern="[a-z][a-z0-9_]*" value={key} onChange={(e) => setKey(e.target.value)} /></label>
        <label className="field"><span className="label">{t('programs.nameEn')}</span><input dir="ltr" required value={nameEn} onChange={(e) => setNameEn(e.target.value)} /></label>
        <label className="field"><span className="label">{t('programs.nameAr')}</span><input dir="rtl" lang="ar" required value={nameAr} onChange={(e) => setNameAr(e.target.value)} /></label>
      </div>
      <div><button type="submit" className="primary" disabled={create.isPending}>{t('tags.create')}</button></div>
      {create.isError && <Notice kind="error">{apiErrorText(create.error, t)}</Notice>}
    </form>
  );
}
