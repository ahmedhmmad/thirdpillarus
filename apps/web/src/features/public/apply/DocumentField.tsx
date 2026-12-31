import { useState } from 'react';
import { DOC_MISSING_REASONS } from '@bms/shared/src/schemas/families';
import { DOCUMENT_CONTENT_TYPES, MAX_DOCUMENT_BYTES } from '@bms/shared/src/schemas/documents';
import { PUBLIC_MAX_FILES, PUBLIC_SEVERAL_FILES } from '@bms/shared/src/schemas/public-application';
import type { IntakeQuestion } from '@bms/shared/src/forms/intake-questions';
import { Check, Field, options, Select } from './fields';
import { docKey } from './model';
import type { StepProps } from './step';
import { t, tt, type StringKey } from './strings';
import type { Draft } from './types';

type Doc = NonNullable<Draft['documents']>[number];
const PICTURES: readonly string[] = DOCUMENT_CONTENT_TYPES.filter((c) => c.startsWith('image/'));

/** One document: a file (kept in this page until the application is sent), or "I don't have this right now" with the reason. */
export function DocumentField({ q, needed, personKey, lang, draft, errors, update, blur, files, setFiles }: StepProps & { q: IntakeQuestion; needed: boolean; personKey: string }) {
  const [refused, setRefused] = useState<StringKey | undefined>(undefined);
  const key = docKey(personKey, q.id);
  const field = `documents.${key}`;
  const id = field.replace(/\./g, '-');
  const doc = draft.documents?.find((d) => d.personKey === personKey && d.question === q.id);
  const chosen = files[key] ?? [];
  const several = PUBLIC_SEVERAL_FILES.includes(q.id);
  const kinds = q.id === 'photo' ? PICTURES : DOCUMENT_CONTENT_TYPES;
  const write = (d: Omit<Doc, 'personKey' | 'question'> | null): void => {
    update({ documents: [...(draft.documents ?? []).filter((x) => x !== doc), ...(d ? [{ personKey, question: q.id, ...d }] : [])] });
    blur();
  };
  const add = (list: FileList | null): void => {
    const picked = [...(list ?? [])];
    if (picked.length === 0) return;
    const bad = picked.some((f) => !kinds.includes(f.type)) ? (q.id === 'photo' ? 'fileImage' : 'fileType') : picked.some((f) => f.size > MAX_DOCUMENT_BYTES) ? 'fileTooBig' : undefined;
    setRefused(bad);
    if (bad) return;
    setFiles(key, several ? [...chosen, ...picked].slice(0, PUBLIC_MAX_FILES) : picked.slice(0, 1));
    write({ state: 'file' });
  };
  const remove = (f: File): void => {
    const left = chosen.filter((x) => x !== f);
    setFiles(key, left);
    if (left.length === 0) write(null);
  };
  const missing = doc?.state === 'missing';
  const reasons = DOC_MISSING_REASONS.filter((r) => r !== 'never_had' || q.neverHad || doc?.reason === r);
  const label = needed ? q.label[lang] : t(lang, 'optional', { label: q.label[lang] });
  const error = refused ?? errors[field];
  return (
    <div className="apl-doc">
      {missing ? (
        <Field id={`${id}-why`} field={field} label={`${label} – ${t(lang, 'noDocWhy')}`} lang={lang} error={error}>
          {(a) => <Select {...a} lang={lang} options={options(tt(lang).reasons, reasons)} value={doc.reason} onChange={(r) => write({ state: 'missing', ...(r ? { reason: r as NonNullable<Doc['reason']> } : {}) })} />}
        </Field>
      ) : (
        <Field id={id} field={field} label={label} lang={lang} error={error}>
          {(a) => (
            <>
              {chosen.map((f) => (
                <span key={`${f.name}-${f.lastModified}-${f.size}`} className="apl-file">
                  <bdi>{f.name}</bdi>
                  <button type="button" className="apl-link" onClick={() => remove(f)} aria-label={t(lang, 'removeFile', { name: f.name })}>{t(lang, 'remove')}</button>
                </span>
              ))}
              {chosen.length === 0 || (several && chosen.length < PUBLIC_MAX_FILES) ? (
                <span className="apl-pick">
                  <input {...a} type="file" accept={kinds.join(',')} multiple={several} onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
                  <span aria-hidden="true">{t(lang, chosen.length > 0 ? 'addFile' : 'chooseFile')}</span>
                </span>
              ) : null}
            </>
          )}
        </Field>
      )}
      {needed ? <Check id={`${id}-none`} lang={lang} checked={missing} onChange={(on) => { setRefused(undefined); setFiles(key, []); write(on ? { state: 'missing' } : null); }}>{t(lang, 'noDoc')}</Check> : null}
    </div>
  );
}
