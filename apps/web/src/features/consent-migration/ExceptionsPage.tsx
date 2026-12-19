import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CONSENT_ARRANGEMENTS } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { nameFor, useCountries } from '../../api/hooks';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Field, Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import type { Lang } from '../../i18n/format';
import { useMe } from '../auth/me';
import { useExceptions, whenText, type ConsentException } from './consent-migration-api';
import './consent-migration.css';

/** The kinds that take a grant or decline per person; the others only take the arrangement. */
const DECIDES = new Set(['shared_across_households', 'relative_number', 'ambiguous']);

/** Consent follow-up (design 12.5): a System Admin or a Country Manager of the country records the arrangement and decides, per person, grant or decline. */
export function ExceptionsPage() {
  const { t } = useTranslation();
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('consent_migration') || c.permissions.includes('approve_overrides'));
  const at = screenCountry(useWorkspace().value, allowed);
  if (at.kind !== 'ok') return <WorkspaceGate className="page cm-page" title={t('consentFollowUp.title')} kind={at.kind} forbidden={t('consentFollowUp.forbidden')} />;
  return <Screen key={at.country.countryId} countryId={at.country.countryId} />;
}

function Screen({ countryId }: { countryId: string }) {
  const { t, i18n } = useTranslation();
  const lang: Lang = i18n.language === 'ar' ? 'ar' : 'en';
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const [tab, setTab] = useState<'open' | 'resolved'>('open');
  const q = useExceptions(countryId, tab);
  return (
    <section className="page cm-page">
      <PageHeader eyebrow={country ? nameFor(country, i18n.language) : undefined} title={t('consentFollowUp.title')} />
      <p className="cm-help">{t('consentFollowUp.intro')}</p>
      <div role="tablist" aria-label={t('consentFollowUp.title')} className="tabs-pills">
        {(['open', 'resolved'] as const).map((k) => (
          <button key={k} type="button" role="tab" id={`cf-tab-${k}`} aria-selected={tab === k} aria-controls="cf-panel" tabIndex={tab === k ? 0 : -1} onClick={() => setTab(k)}>{t(`consentFollowUp.${k}`)}</button>
        ))}
      </div>
      <div id="cf-panel" role="tabpanel" aria-labelledby={`cf-tab-${tab}`} className="cm-stack">
        {q.isPending ? <p aria-busy="true">{t('common.loading')}</p> : q.isError ? <Notice kind="error">{apiErrorText(q.error, t)}</Notice> : q.data.length === 0 ? (
          <EmptyState>{t('consentFollowUp.empty')}</EmptyState>
        ) : q.data.map((x) => <Item key={x.id} item={x} countryId={countryId} lang={lang} />)}
      </div>
    </section>
  );
}

function Item({ item, countryId, lang }: { item: ConsentException; countryId: string; lang: Lang }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const decides = DECIDES.has(item.kind) && item.batchId !== null;
  const [arrangement, setArrangement] = useState<string>(CONSENT_ARRANGEMENTS[0]);
  const [note, setNote] = useState('');
  const [grant, setGrant] = useState<Record<string, boolean>>({});
  const resolve = useMutation({
    mutationFn: () => api<ConsentException>('/api/consent-exceptions', {
      headers: { 'x-country-id': countryId },
      json: { exceptionId: item.id, arrangement, ...(note.trim() ? { note: note.trim() } : {}), decisions: decides ? item.persons.map((p) => ({ personId: p.personId, grant: grant[p.personId] === true })) : [] },
    }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['consent-exceptions', countryId] }),
  });
  // Every person needs an explicit decision: nothing is granted or declined by leaving a choice untouched.
  const undecided = decides && item.persons.some((p) => grant[p.personId] === undefined);
  const submit = (e: FormEvent) => { e.preventDefault(); if (!undecided && !resolve.isPending) resolve.mutate(); };
  const heading = `cf-${item.id}-h`;
  return (
    <article className="card cm-item" aria-labelledby={heading} data-exception={item.id}>
      <div className="cm-head">
        <h2 id={heading}>{t(`consentFollowUp.kinds.${item.kind}`, { defaultValue: item.kind })}</h2>
        <Badge tone={item.status === 'open' ? 'warn' : 'success'}>{t(`consentFollowUp.${item.status}`)}</Badge>
      </div>
      <p className="cm-meta">
        {item.maskedPhone && <Ltr>{item.maskedPhone}</Ltr>} <DateText>{whenText(item.createdAt, lang)}</DateText>
      </p>
      {item.status === 'resolved' ? (
        <p role="status" className="cm-resolved">
          {t('consentFollowUp.resolvedLine', { arrangement: t(`consentFollowUp.arrangements.${item.resolution?.arrangement ?? 'other'}`, { defaultValue: item.resolution?.arrangement ?? '' }), granted: item.resolution?.granted ?? 0 })}
          {item.resolution?.note ? <> <bdi dir="auto">{item.resolution.note}</bdi></> : null}
        </p>
      ) : (
        <form className="cm-stack" onSubmit={submit}>
          {item.persons.length > 0 && (
            <>
              <h3>{t('consentFollowUp.people')}</h3>
              <ul className="cm-people">
                {item.persons.map((p) => (
                  <li key={p.personId}>
                    <span className="cm-person"><bdi dir="auto">{p.name ?? '—'}</bdi>{p.refCode ? <> <Ltr>{p.refCode}</Ltr></> : null}</span>
                    {decides && (
                      <fieldset className="cm-decide">
                        <legend className="cm-sr">{t('consentFollowUp.decide', { name: p.name ?? p.refCode ?? '' })}</legend>
                        <label className="cm-check"><input type="radio" name={`d-${item.id}-${p.personId}`} checked={grant[p.personId] === true} onChange={() => setGrant((g) => ({ ...g, [p.personId]: true }))} /> {t('consentFollowUp.grant')}</label>
                        <label className="cm-check"><input type="radio" name={`d-${item.id}-${p.personId}`} checked={grant[p.personId] === false} onChange={() => setGrant((g) => ({ ...g, [p.personId]: false }))} /> {t('consentFollowUp.decline')}</label>
                      </fieldset>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="cm-help">{decides ? t('consentFollowUp.scopeNote') : t('consentFollowUp.noDecisions')}</p>
          <Field id={`cf-${item.id}-arr`} label={t('consentFollowUp.arrangement')}>
            {(id, a11y) => (
              <select id={id} value={arrangement} onChange={(e) => setArrangement(e.target.value)} {...a11y}>
                {CONSENT_ARRANGEMENTS.map((a) => <option key={a} value={a}>{t(`consentFollowUp.arrangements.${a}`)}</option>)}
              </select>
            )}
          </Field>
          <Field id={`cf-${item.id}-note`} label={t('consentFollowUp.note')}>
            {(id, a11y) => <input id={id} dir="auto" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} {...a11y} />}
          </Field>
          {resolve.isError && <Notice kind="error">{apiErrorText(resolve.error, t)}</Notice>}
          <div className="cm-actions">
            <button type="submit" className="primary" disabled={undecided || resolve.isPending}>{resolve.isPending ? t('consentFollowUp.resolving') : t('consentFollowUp.resolve')}</button>
          </div>
        </form>
      )}
    </article>
  );
}

