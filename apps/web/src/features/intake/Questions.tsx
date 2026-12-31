import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  askedNow, DOC_MISSING_REASONS, DOCUMENT_CONTENT_TYPES, INTAKE_CHOICES, isNeeded, PUBLIC_MAX_FILES, PUBLIC_SEVERAL_FILES,
  type IntakeAnswer, type IntakeBlock, type IntakeFacts, type IntakeQuestion, type IntakeScope,
} from '@bms/shared';
import { NumberInput, TextInput, latinDigits } from '../../ui/inputs';
import { PillGroup } from '../../ui/PillGroup';
import { fileProblem } from '../beneficiaries/Documents';
import { fileKey, useIntakeFiles } from './files';
import type { DocForm } from './model';
import { Err, EField } from './PersonFields';

const useLang = (): 'en' | 'ar' => (useTranslation().i18n.language === 'ar' ? 'ar' : 'en');
const choicesOf = (q: IntakeQuestion, lang: 'en' | 'ar') => Object.entries(INTAKE_CHOICES[q.choices!]!).map(([v, l]) => [v, l[lang]] as const);

function OneQuestion({ id, q, value, onChange, err, required }: { id: string; q: IntakeQuestion; value: IntakeAnswer | undefined; onChange: (v: IntakeAnswer) => void; err: string | undefined; required: boolean }) {
  const { t } = useTranslation();
  const lang = useLang();
  const label = q.label[lang];
  const text = typeof value === 'string' ? value : '';
  if (q.type === 'choice') {
    const options = choicesOf(q, lang);
    if (options.length <= 3) return <PillGroup name={id} legend={label} value={text} options={options} required={required} err={err} onChange={onChange} />;
    return (
      <EField id={id} label={label} err={err} required={required}>
        {(fid, a) => (
          <select id={fid} {...a} value={text} onChange={(e) => onChange(e.target.value)}>
            <option value="">{t('intake.choose')}</option>
            {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        )}
      </EField>
    );
  }
  if (q.type === 'multi') {
    const chosen = Array.isArray(value) ? value : [];
    return (
      <fieldset className="in-scopes in-wide" aria-invalid={err ? true : undefined} aria-describedby={err ? `${id}-err` : undefined}>
        <legend className="label">{label}{required && <span className="required" aria-hidden="true" />}</legend>
        <div className="in-choices">
          {choicesOf(q, lang).map(([v, l]) => (
            <label key={v} className="in-check"><input type="checkbox" checked={chosen.includes(v)} onChange={(e) => onChange(e.target.checked ? [...chosen, v] : chosen.filter((x) => x !== v))} /> <span>{l}</span></label>
          ))}
        </div>
        <Err id={`${id}-err`} k={err} />
      </fieldset>
    );
  }
  return (
    <EField id={id} label={label} err={err} required={required}>
      {(fid, a) => (
        <>
          {q.type === 'date' ? <input id={fid} {...a} type="date" dir="ltr" value={text} onChange={(e) => onChange(e.target.value)} />
            : q.type === 'phone' ? <input id={fid} {...a} type="tel" dir="ltr" value={text} onChange={(e) => onChange(latinDigits(e.target.value))} />
            : q.type === 'text' ? <TextInput id={fid} {...a} maxLength={1000} value={text} onValueChange={onChange} />
            : <NumberInput id={fid} {...a} value={text} onValueChange={onChange} />}
          {q.help && <span className="in-meta">{q.help[lang]}</span>}
        </>
      )}
    </EField>
  );
}

/** A document of the list: a file (or several photos), or, for a required one, why it is not here now. */
export function DocumentQuestion({ personKey, q, doc, onDoc, err, required }: { personKey: string; q: IntakeQuestion; doc: DocForm | undefined; onDoc: (d: DocForm) => void; err: string | undefined; required: boolean }) {
  const { t } = useTranslation();
  const lang = useLang();
  const { files, setFiles } = useIntakeFiles();
  const [refused, setRefused] = useState<string | null>(null);
  const [round, setRound] = useState(0); // a new input after each choice, so the same file can be chosen again
  const id = `${personKey}-${q.id}`;
  const have = files[fileKey(personKey, q.id)] ?? [];
  const several = PUBLIC_SEVERAL_FILES.includes(q.id);
  const missing = doc?.state === 'missing';
  const keep = (next: File[]) => {
    setFiles(personKey, q.id, next);
    onDoc({ state: next.length > 0 ? 'file' : '', reason: '' });
  };
  const add = (list: FileList | null) => {
    const picked = [...(list ?? [])];
    if (picked.length === 0) return;
    const bad = picked.map(fileProblem).find(Boolean) ?? null;
    setRefused(bad);
    setRound((n) => n + 1);
    if (!bad) keep(several ? [...have, ...picked].slice(0, PUBLIC_MAX_FILES) : picked.slice(0, 1));
  };
  return (
    <div className="in-doc" data-doc={q.id}>
      {missing ? (
        <EField id={`${id}-reason`} label={`${q.label[lang]}: ${t('intake.docs.reason')}`} err={err} required>
          {(fid, a) => (
            <select id={fid} {...a} value={doc.reason} onChange={(e) => onDoc({ state: 'missing', reason: e.target.value })}>
              <option value="">{t('intake.choose')}</option>
              {DOC_MISSING_REASONS.filter((r) => r !== 'never_had' || q.neverHad).map((r) => <option key={r} value={r}>{t(`intake.docs.reasons.${r}`)}</option>)}
            </select>
          )}
        </EField>
      ) : (
        <EField id={id} label={q.label[lang]} err={refused ?? err} required={required}>
          {(fid, a) => (
            <>
              {have.map((f, i) => (
                <span key={`${f.name}-${i}`} className="in-file">
                  <span dir="auto">{f.name}</span>
                  <button type="button" className="danger compact" aria-label={t('intake.docs.removeFile', { name: f.name })} onClick={() => keep(have.filter((_, j) => j !== i))}>{t('intake.remove')}</button>
                </span>
              ))}
              {(have.length === 0 || (several && have.length < PUBLIC_MAX_FILES)) && (
                <input key={round} id={fid} {...a} type="file" multiple={several} accept={DOCUMENT_CONTENT_TYPES.join(',')} onChange={(e) => add(e.target.files)} />
              )}
            </>
          )}
        </EField>
      )}
      {required && (
        <label className="in-check">
          <input type="checkbox" checked={missing} onChange={(e) => { setRefused(null); setFiles(personKey, q.id, []); onDoc({ state: e.target.checked ? 'missing' : '', reason: '' }); }} /> <span>{t('field.intake.docNotNow')}</span>
        </label>
      )}
    </div>
  );
}

/** The questions of one block of the shared list that apply now (packages/shared/src/forms/intake-questions.ts), in its order and with its rules. */
export function Questions({ scope, block, facts, answers, onAnswer, errors, owner, docs = {}, onDoc, only }: {
  scope: IntakeScope; block: IntakeBlock; facts: IntakeFacts; answers: Record<string, IntakeAnswer>; onAnswer: (id: string, v: IntakeAnswer) => void;
  /** By question id, for the answers and the documents of this owner. */
  errors: Record<string, string>;
  /** The person whose documents these are (the applicant for the family's). */
  owner?: string; docs?: Record<string, DocForm>; onDoc?: (id: string, d: DocForm) => void; only?: (q: IntakeQuestion) => boolean;
}) {
  const idp = useId();
  const asked = askedNow(scope, facts, block).filter((q) => !only || only(q));
  if (asked.length === 0) return null;
  return (
    <div className="grid" data-block={block}>
      {asked.map((q) => (q.type === 'file'
        ? owner && onDoc && <DocumentQuestion key={q.id} personKey={owner} q={q} doc={docs[q.id]} onDoc={(d) => onDoc(q.id, d)} err={errors[q.id]} required={isNeeded(q, facts)} />
        : <OneQuestion key={q.id} id={`${idp}${q.id}`} q={q} value={answers[q.id]} onChange={(v) => onAnswer(q.id, v)} err={errors[q.id]} required={isNeeded(q, facts)} />))}
    </div>
  );
}
