import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { strayPlaceholder, WAKALAH_TEXT_FIELDS, WAKALAH_TEXT_PLACEHOLDERS, type WakalahText, type WakalahTextField, type WakalahWordingVersion } from '@bms/shared';
import { api } from '../../api/client';
import { dateText, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TextInput } from '../../ui/inputs';
import { bodyOf, EField, errorKey, Problem } from '../beneficiaries/errors';
import { nameOf } from '../beneficiaries/types';
import './zakat.css';

interface History { current: WakalahWordingVersion; draft: WakalahWordingVersion | null; versions: WakalahWordingVersion[] }
interface Texts { en: WakalahText; ar: WakalahText }
const KEY = ['wakalah-wordings'];
const LANGS = ['en', 'ar'] as const;
const LONG: WakalahTextField[] = ['statement', 'introSelf', 'introGuardian'];

/** What is wrong with one part of the text, as an i18n key, or null. The same rules as WakalahTextSchema. */
export function partProblem(field: WakalahTextField, text: string): 'required' | 'placeholder' | 'stray' | 'long' | null {
  const mark = WAKALAH_TEXT_PLACEHOLDERS[field];
  if (!text.trim()) return 'required';
  if (text.trim().length > 5000) return 'long';
  if (mark && !text.includes(mark)) return 'placeholder';
  return strayPlaceholder(field, text) ? 'stray' : null;
}

/** Every part of a wording, readable, in both languages. The braces stay: they show where the name and the project go. */
function FullText({ v }: { v: WakalahWordingVersion }) {
  const { t } = useTranslation();
  return (
    <div className="ww-pair">
      {LANGS.map((l) => (
        <div key={l} className="tile zk-wording">
          <strong>{t(l === 'en' ? 'zakat.wording.langEn' : 'zakat.wording.langAr')}</strong>
          <dl className="ww-parts">
            {WAKALAH_TEXT_FIELDS.map((f) => (
              <div key={f}><dt>{t(`zakat.wording.f.${f}`)}</dt><dd lang={l} dir={l === 'ar' ? 'rtl' : 'ltr'}>{(l === 'en' ? v.textEn : v.textAr)[f]}</dd></div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

/** Who wrote and approved a version, when and on what reference. An unapproved version says so. */
function Facts({ v }: { v: WakalahWordingVersion }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const day = (iso: string) => dateText(new Date(iso), lang, undefined, true);
  return (
    <dl className="ww-facts">
      <div><dt>{t('zakat.wording.since')}</dt><dd>{v.inUseFrom ? day(v.inUseFrom) : t('zakat.wording.sinceStart')}</dd></div>
      {v.editedByName && <div><dt>{t('zakat.wording.editedBy')}</dt><dd dir="auto">{nameOf(v.editedByName, lang)}</dd></div>}
      <div><dt>{t('zakat.wording.approvedBy')}</dt><dd dir="auto">{v.approvedByName ? nameOf(v.approvedByName, lang) : t('zakat.wording.nobody')}</dd></div>
      {v.approvedAt && <div><dt>{t('zakat.wording.approvedOn')}</dt><dd>{day(v.approvedAt)}</dd></div>}
      {v.reference && <div><dt>{t('zakat.wording.reference')}</dt><dd dir="auto">{v.reference}</dd></div>}
    </dl>
  );
}

/** An unapproved text is marked as such: "not yet" while it is in use, and that it was used without an approval once it is replaced. */
function StatusBadge({ v, inUse }: { v: WakalahWordingVersion; inUse: boolean }) {
  const { t } = useTranslation();
  return <Badge tone={v.approvedAt ? 'success' : 'warn'}>{v.approvedAt ? t('zakat.wording.approved') : inUse ? t('zakat.wording.notApproved') : t('zakat.wording.neverApproved')}</Badge>;
}

/** Zakat settings, "Wakalah wording": the text in use, one draft, its approval with a reference, and every version. */
export function WakalahWordingSettings() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api<History>('/api/wakalah/wording/versions'), retry: false });
  // null = nothing typed since the last save: the fields show the saved draft, or the wording in use.
  const [edit, setEdit] = useState<Texts | null>(null);
  const [tried, setTried] = useState(false);
  const [reference, setReference] = useState('');
  const [approvedLabel, setApprovedLabel] = useState<string | null>(null);

  const saveM = useMutation({
    mutationFn: (x: Texts) => api('/api/wakalah/wording/draft', { method: 'PUT', json: { textEn: x.en, textAr: x.ar } }),
    // what was typed while the save was on its way stays, as an unsaved change
    onSuccess: async (_, saved) => { await qc.invalidateQueries({ queryKey: KEY }); setEdit((now) => (now === saved ? null : now)); setTried(false); },
  });
  const approveM = useMutation({
    mutationFn: (editedAt: string) => api<WakalahWordingVersion>('/api/wakalah/wording/approve', { json: { reference: reference.trim(), editedAt } }),
    onSuccess: async (v) => { setReference(''); setApprovedLabel(v.label); await qc.invalidateQueries({ queryKey: KEY }); },
    onError: async (e) => { if (['wakalah_draft_changed', 'wakalah_no_draft'].includes(String(bodyOf(e).error))) await qc.invalidateQueries({ queryKey: KEY }); },
  });

  if (q.isPending) return <p aria-busy="true">{t('common.loading')}</p>;
  if (q.isError) return <Notice kind="error">{t(errorKey(q.error))}</Notice>;
  const { current, draft, versions } = q.data;
  const base = draft ?? current;
  const texts: Texts = edit ?? { en: base.textEn, ar: base.textAr };
  const problems = LANGS.flatMap((l) => WAKALAH_TEXT_FIELDS.map((f) => partProblem(f, texts[l][f]))).some(Boolean);
  const type = (l: 'en' | 'ar', f: WakalahTextField, v: string) => {
    setEdit({ ...texts, [l]: { ...texts[l], [f]: v } });
    setApprovedLabel(null); saveM.reset(); approveM.reset();
  };
  const save = () => { setTried(true); setApprovedLabel(null); approveM.reset(); if (!problems) saveM.mutate(texts); };

  return (
    <div className="ww">
      <p className="zs-help">{t('zakat.wording.help')}</p>

      <section className="card" aria-labelledby="ww-use" data-testid="wording-in-use">
        <h2 id="ww-use">{t('zakat.wording.inUse')}</h2>
        <p className="zk-version"><Badge tone="info"><Ltr>{current.label}</Ltr></Badge> <StatusBadge v={current} inUse /></p>
        <Facts v={current} />
        <FullText v={current} />
      </section>

      <form className="card" noValidate aria-label={t('zakat.wording.draftTitle')} onSubmit={(e) => { e.preventDefault(); save(); }}>
        <h2>{t('zakat.wording.draftTitle')}</h2>
        <p className="zs-note">
          {draft
            ? t('zakat.wording.draftSaved', { name: nameOf(draft.editedByName, lang), date: dateText(new Date(draft.editedAt), lang, undefined, true) })
            : t('zakat.wording.noDraft')}
        </p>
        <p className="zs-note">{t('zakat.wording.both', { name: '{name}', project: '{project}' })}</p>
        {WAKALAH_TEXT_FIELDS.map((f) => (
          <fieldset key={f} className="ww-field">
            <legend>{t(`zakat.wording.f.${f}`)}</legend>
            <div className="ww-pair">
              {LANGS.map((l) => {
                const p = tried ? partProblem(f, texts[l][f]) : null;
                const id = `ww-${f}-${l}`;
                return (
                  <div className="field" key={l}>
                    <label className="label" htmlFor={id}>{t(l === 'en' ? 'zakat.wording.langEn' : 'zakat.wording.langAr')}</label>
                    <textarea id={id} lang={l} dir={l === 'ar' ? 'rtl' : 'ltr'} rows={LONG.includes(f) ? 8 : 2} value={texts[l][f]} onChange={(e) => type(l, f, e.target.value)}
                      {...(p ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-err` } : {})} />
                    {p && <span id={`${id}-err`} role="alert" className="field-error">{t(`zakat.wording.err.${p}`, { mark: (p === 'stray' ? strayPlaceholder(f, texts[l][f]) : WAKALAH_TEXT_PLACEHOLDERS[f]) ?? '' })}</span>}
                  </div>
                );
              })}
            </div>
          </fieldset>
        ))}
        <Problem k={saveM.isError ? errorKey(saveM.error) : null} />
        {saveM.isSuccess && !edit && draft && <Notice kind="ok">{t('zakat.wording.saved')}</Notice>}
        <div className="zs-actions"><button type="submit" disabled={saveM.isPending}>{t('zakat.wording.save')}</button></div>
      </form>

      <form className="card" noValidate aria-label={t('zakat.wording.approveTitle')} onSubmit={(e) => { e.preventDefault(); if (draft && !edit && reference.trim()) approveM.mutate(draft.editedAt); }}>
        <h2>{t('zakat.wording.approveTitle')}</h2>
        <p className="zs-note">{t('zakat.wording.approveHelp')}</p>
        <EField id="ww-reference" label={t('zakat.settings.reference')}>{(i, a) => <TextInput id={i} {...a} maxLength={500} value={reference} onValueChange={setReference} />}</EField>
        {(!draft || edit) && <p className="zs-note">{t('zakat.wording.saveFirst')}</p>}
        <Problem k={approveM.isError ? errorKey(approveM.error) : null} />
        {approvedLabel && <Notice kind="ok">{t('zakat.wording.approvedOk', { version: approvedLabel })}</Notice>}
        <div className="zs-actions"><button type="submit" className="primary" disabled={!draft || edit !== null || !reference.trim() || approveM.isPending}>{t('zakat.wording.approve')}</button></div>
      </form>

      <h2 className="zs-history">{t('zakat.wording.history')}</h2>
      {versions.map((v) => (
        <details key={v.id} className="card ww-version" data-testid={`wording-${v.label}`}>
          <summary>
            <Ltr>{v.label}</Ltr> <StatusBadge v={v} inUse={v.id === current.id} /> {v.id === current.id && <Badge tone="info">{t('zakat.wording.inUse')}</Badge>}
          </summary>
          <Facts v={v} />
          <FullText v={v} />
        </details>
      ))}
    </div>
  );
}
