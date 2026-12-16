import { WithLanguages } from '../../i18n/WithLanguages';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { uuidSchema } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { useCountries } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { screenCountry } from '../../app/workspace-model';
import { formatDay } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { useMe } from '../auth/me';
import '../distributions/print.css';
import { preloadQr, qrDataUrl } from './qr';
import { nameOf, type Household } from './types';

/** What the front of a card shows. `qr` is the image of the token; the token itself is not kept here. */
export interface CardFaceData {
  ref: string | null; nameEn: string; nameAr: string; line: string; line2?: string; qr: string;
}

/** The front of the card (IDCard.dc.html), bilingual whatever the page language; drawn in em so it prints at 85.6 x 54 mm. */
export function CardFront({ card }: { card: CardFaceData }) {
  const { i18n } = useTranslation();
  const en = i18n.getFixedT('en');
  const ar = i18n.getFixedT('ar');
  const initial = Array.from(card.nameEn || card.nameAr)[0] ?? '';
  return (
    <div className="idc idc-front" data-testid="card-front">
      <div className="idc-top">
        <img className="idc-logo" src="/brand/logo-352.webp" alt="Third Pillar" />
        <div className="idc-top-end">
          <span className="idc-title">
            <span className="idc-title-en">{en('idCard.face.title')}</span>
            <span className="idc-title-ar" dir="rtl" lang="ar">{ar('idCard.face.title')}</span>
          </span>
          <span className="idc-idlabel">{en('idCard.face.familyId')}</span>
          <span className="idc-idlabel-ar" dir="rtl" lang="ar">{ar('idCard.face.familyId')}</span>
          <span className="idc-ref" dir="ltr" data-testid="card-ref">{card.ref ?? ''}</span>
        </div>
      </div>
      <div className="idc-body">
        <span className="idc-photo" aria-hidden="true"><span className="idc-initial">{initial}</span></span>
        <div className="idc-person">
          {card.nameEn ? <span className="idc-name-en" dir="auto">{card.nameEn}</span> : null}
          {card.nameAr ? <span className={card.nameEn ? 'idc-name-ar' : 'idc-name-en'} dir="rtl" lang="ar">{card.nameAr}</span> : null}
          <span className="idc-meta" dir="auto">{card.line}</span>
          {card.line2 ? <span className="idc-meta" dir="auto">{card.line2}</span> : null}
        </div>
        <div className="idc-qr">
          <img src={card.qr} alt={en('idCard.face.qrAlt')} />
          <span className="idc-qr-en">{en('idCard.face.scan')}</span>
          <span className="idc-qr-ar" dir="rtl" lang="ar">{ar('idCard.face.scan')}</span>
        </div>
      </div>
    </div>
  );
}

export function CardBack() {
  const { t } = useTranslation();
  return <div className="idc idc-back" role="img" aria-label={t('idCard.backBlank')} data-testid="card-back" />;
}

/** The household's head, as the card names them. */
function headOf(h: Household) {
  return h.members.find((m) => m.roleInHousehold === 'head') ?? h.members[0];
}

/**
 * Family ID card (IDCard.dc.html). The card is printed from memory: the token comes back once from POST /family-token, the QR
 * is drawn from it in the browser, and nothing is stored, so a reload asks for a new card. Issuing a new card revokes the earlier one,
 * so a confirmation says so first (the page cannot see whether a card was printed before).
 */
export function IdCardPrint() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const [sp] = useSearchParams();
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('records') && (c.permissions.includes('records_edit') || c.permissions.includes('distributions')));
  const linked = sp.get('country');
  const fromLink = allowed.find((c) => c.countryId === linked);
  const ws = useWorkspace().value;
  const at = fromLink ? ({ kind: 'ok', country: fromLink } as const) : screenCountry(ws, allowed);
  if (at.kind !== 'ok') return <WorkspaceGate className="page pr-page" title={t('idCard.title')} kind={at.kind} />;
  return <WithLanguages langs={['en', 'ar']}><Screen key={`${at.country.countryId}:${id}`} id={id} countryId={at.country.countryId} /></WithLanguages>;
}

function Screen({ id, countryId }: { id: string; countryId: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const en = i18n.getFixedT('en');
  const headers = { 'x-country-id': countryId };
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const valid = uuidSchema.safeParse(id).success;
  const hh = useQuery({ queryKey: ['household', id, countryId, 'card'], enabled: valid, retry: false, queryFn: () => api<Household>(`/api/households/${encodeURIComponent(id)}`, { headers }) });
  const [confirming, setConfirming] = useState(false);
  // The only place the plaintext lives: this component's state (the QR image is what is kept, and only until the page closes).
  const [issued, setIssued] = useState<{ qr: string; issuedAt: string } | null>(null);
  const issue = useMutation({
    mutationFn: async () => {
      await preloadQr();
      const r = await api<{ token: string; ref: string; issuedAt: string }>(`/api/households/${encodeURIComponent(id)}/family-token`, { method: 'POST', headers });
      return { qr: await qrDataUrl(r.token), issuedAt: r.issuedAt };
    },
    onSuccess: (r) => { setConfirming(false); setIssued(r); },
    onError: () => setConfirming(false),
  });

  const back = <Link to={`/beneficiaries/${encodeURIComponent(id)}?country=${countryId}`} className="dl-link noprint">{t('idCard.back')}</Link>;
  if (!valid || hh.isError) {
    return <section className="page pr-page">{back}<PageHeader title={t('idCard.title')} />{!(valid && isCountryLocked(hh.error)) && <Notice kind="error">{valid ? apiErrorText(hh.error, t) : t('beneficiaries.err.notFound')}</Notice>}</section>;
  }
  if (!hh.data) return <section className="page pr-page"><p>{t('common.loading')}</p></section>;
  const h = hh.data;
  const head = headOf(h);
  const active = h.status === 'active' || h.status === 'active_imported';
  const card: CardFaceData | null = issued ? {
    ref: h.refCode, nameEn: head?.nameEn ?? '', nameAr: head?.nameAr ?? '',
    line: `${en('idCard.face.head')}${country ? ` · ${country.nameEn}` : ''}`,
    ...(h.approvedAt ? { line2: en('idCard.face.since', { date: formatDay(h.approvedAt, 'en') }) } : {}),
    qr: issued.qr,
  } : null;

  return (
    <section className="page pr-page">
      {back}
      <div className="noprint">
        <PageHeader eyebrow={t('idCard.eyebrow')} title={nameOf(head, lang) || t('beneficiaries.noHead')} titleDir="auto"
          actions={issued ? <button type="button" className="primary" onClick={() => window.print()}>{t('idCard.print')}</button> : undefined} />
      </div>
      <p className="pr-note noprint">{h.refCode ? <>{t('idCard.family')} <Ltr>{h.refCode}</Ltr>. </> : null}{t('idCard.intro')}</p>
      {issue.isError && !isCountryLocked(issue.error) && <Notice kind="error">{apiErrorText(issue.error, t)}</Notice>}
      {!active && <Notice kind="error">{t('errors.household_inactive', { householdRef: h.refCode ?? '' })}</Notice>}
      {!issued && active && !confirming && (
        <>
          <div className="pr-actions noprint"><button type="button" className="primary" onClick={() => { issue.reset(); setConfirming(true); }}>{t('idCard.issue')}</button></div>
          <p className="pr-note-small noprint">{t('idCard.shownOnce')}</p>
        </>
      )}
      {!issued && active && confirming && (
        <div className="card pr-confirm noprint" role="alertdialog" aria-labelledby="ic-confirm-h">
          <h2 id="ic-confirm-h">{t('idCard.confirmTitle')}</h2>
          <p>{t('idCard.confirmBody')}</p>
          <div className="pr-actions">
            <button type="button" className="primary" disabled={issue.isPending} onClick={() => issue.mutate()}>{t(issue.isPending ? 'idCard.issuing' : 'idCard.confirm')}</button>
            <button type="button" disabled={issue.isPending} onClick={() => setConfirming(false)}>{t('idCard.cancel')}</button>
          </div>
        </div>
      )}
      {card && (
        <div className="idc-sheet">
          <p className="pr-note-small noprint">{t('idCard.printHint')}</p>
          <div className="idc-wrap">
            <div className="idc-side"><span className="idc-label">{t('idCard.front')}</span><CardFront card={card} /></div>
            <div className="idc-side"><span className="idc-label">{t('idCard.backLabel')}</span><CardBack /></div>
          </div>
        </div>
      )}
    </section>
  );
}
