import { WithLanguages } from '../../i18n/WithLanguages';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { uuidSchema, type HolderRole } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { useCountries, type Page } from '../../api/hooks';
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
import { nameOf, type DocumentRow, type Household, type Member } from './types';

/** What the front of a card shows. `qr` is the image of the token; the token itself is not kept here. */
export interface CardFaceData {
  ref: string | null; nameEn: string; nameAr: string; line: string; line2?: string; qr: string;
  /** "spouse" adds the bilingual "Spouse card" line; the head's card carries "Head of household" in `line`. */
  role?: HolderRole;
  /** The holder's portrait (printed cards show it when one exists); the initials tile otherwise. */
  photo?: string | null;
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
        <img className="idc-logo" src="/brand/card-logo-navy.png" alt="Third Pillar" />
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
        <span className="idc-photo">
          {card.photo ? <img src={card.photo} alt={en('idCard.face.photoAlt')} /> : <span className="idc-initial" aria-hidden="true">{initial}</span>}
        </span>
        <div className="idc-person">
          {card.nameEn ? <span className="idc-name-en" dir="auto">{card.nameEn}</span> : null}
          {card.nameAr ? <span className={card.nameEn ? 'idc-name-ar' : 'idc-name-en'} dir="rtl" lang="ar">{card.nameAr}</span> : null}
          <span className="idc-meta" dir="auto">{card.line}</span>
          {card.role === 'spouse' ? <span className="idc-meta idc-meta-ar" dir="rtl" lang="ar">{ar('idCard.face.spouse')}</span> : null}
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

/** The back (instructions and the country's helpline), bilingual like the front. The helpline is the country's `settings.helpline`. */
export function CardBack({ helpline }: { helpline?: string | null }) {
  const { i18n } = useTranslation();
  const en = i18n.getFixedT('en');
  const ar = i18n.getFixedT('ar');
  return (
    <div className="idc idc-back" data-testid="card-back" aria-label={en('idCard.backAria')}>
      <div className="idc-back-text">
        <span>{en('idCard.backFace.instructions')}</span>
        <span className="idc-back-ar" dir="rtl" lang="ar">{ar('idCard.backFace.instructions')}</span>
        <span>{en('idCard.backFace.lost')}</span>
        <span className="idc-back-ar" dir="rtl" lang="ar">{ar('idCard.backFace.lost')}</span>
      </div>
      <div className="idc-back-foot">
        <span className="idc-back-row"><span className="idc-back-label">{en('idCard.backFace.helpline')}</span><span className="idc-back-label-ar" dir="rtl" lang="ar">{ar('idCard.backFace.helpline')}</span></span>
        {helpline
          ? <span className="idc-helpline" dir="ltr">{helpline}</span>
          : <span className="idc-back-row"><span className="idc-back-label">{en('idCard.backFace.helplineNone')}</span><span className="idc-back-label-ar" dir="rtl" lang="ar">{ar('idCard.backFace.helplineNone')}</span></span>}
      </div>
    </div>
  );
}

/** The photo document of a person (the document type that the `portrait_photo` upload field defaults to; uploaded, an image), the newest first. */
export function portraitOf(docs: DocumentRow[], personId: string, typeId: string | undefined): DocumentRow | undefined {
  if (!typeId) return undefined;
  return docs.filter((d) => d.personId === personId && d.documentType.id === typeId && d.status === 'uploaded' && (d.contentType ?? '').startsWith('image/'))
    .sort((a, b) => (b.uploadedAt ?? '').localeCompare(a.uploadedAt ?? ''))[0];
}

/** A one-time link to the photo, loaded before the card shows so it is on the page when printed; null (the initials tile) if it cannot be read. */
async function loadPortrait(docId: string, headers: Record<string, string>): Promise<string | null> {
  try {
    const r = await api<{ url: string }>(`/api/documents/${encodeURIComponent(docId)}/url`, { headers, cache: 'no-store' });
    const img = new Image();
    img.src = r.url;
    await img.decode?.();
    return r.url;
  } catch { return null; }
}

/** One issued card as the page keeps it: the QR image (not the token), the photo link and whose card it is. */
interface Issued { qr: string; photo: string | null; personId: string | null; role: HolderRole }
interface IssuedCard { tokenId: string; token: string; ref: string; issuedAt: string; holder: { personId: string; name: string; role: HolderRole } | null }

/** The household's head, as the card names them. */
function headOf(h: Household): Member | undefined {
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
  const qc = useQueryClient();
  const [issued, setIssued] = useState<Issued[] | null>(null);
  const issue = useMutation({
    mutationFn: async (docs: DocumentRow[]): Promise<Issued[]> => {
      await preloadQr();
      // One card per holder: the head's and, where the country allows spouse cards, each spouse's.
      const r = await api<{ cards: IssuedCard[] }>(`/api/households/${encodeURIComponent(id)}/family-token`, { method: 'POST', headers });
      // The photo type is the one the portrait upload field defaults to, not a name that an admin may rename. Unknown: no photo.
      const types = await qc.fetchQuery({ queryKey: ['document-types'], queryFn: () => api<Page<{ id: string; defaultFor: string[]; active: boolean }>>('/api/document-types'), staleTime: 30 * 60_000 }).catch(() => null);
      const photoTypeId = types?.items.find((d) => d.active && d.defaultFor.includes('portrait_photo'))?.id;
      return Promise.all(r.cards.map(async (c) => {
        const photoDoc = c.holder ? portraitOf(docs, c.holder.personId, photoTypeId) : undefined;
        const [qr, photo] = await Promise.all([qrDataUrl(c.token), photoDoc ? loadPortrait(photoDoc.id, headers) : Promise.resolve(null)]);
        return { qr, photo, personId: c.holder?.personId ?? null, role: c.holder?.role ?? 'head' };
      }));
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
  const active = h.status === 'active' || h.status === 'active_imported';
  const head = headOf(h);
  const helpline = typeof country?.settings.helpline === 'string' && country.settings.helpline.trim() ? country.settings.helpline.trim() : null;
  const cards = (issued ?? []).map((c) => {
    const who: Pick<Member, 'nameEn' | 'nameAr'> | undefined = h.members.find((m) => m.id === c.personId) ?? head;
    const role = c.role === 'spouse' ? en('idCard.face.spouse') : en('idCard.face.head');
    return {
      key: c.personId ?? 'head',
      card: {
        ref: h.refCode, nameEn: who?.nameEn ?? '', nameAr: who?.nameAr ?? '',
        line: `${role}${country ? ` · ${country.nameEn}` : ''}`,
        ...(h.approvedAt ? { line2: en('idCard.face.since', { date: formatDay(h.approvedAt, 'en') }) } : {}),
        qr: c.qr, role: c.role, photo: c.photo,
      } satisfies CardFaceData,
    };
  });

  return (
    <section className="page pr-page">
      {back}
      <div className="noprint">
        <PageHeader eyebrow={t('idCard.eyebrow')} title={nameOf(head, lang) || t('beneficiaries.noHead')} titleDir="auto"
          actions={cards.length ? <button type="button" className="primary" onClick={() => window.print()}>{t('idCard.print')}</button> : undefined} />
      </div>
      <p className="pr-note noprint">{h.refCode ? <>{t('idCard.family')} <Ltr>{h.refCode}</Ltr>. </> : null}{t('idCard.intro')}</p>
      {issue.isError && !isCountryLocked(issue.error) && <Notice kind="error">{apiErrorText(issue.error, t)}</Notice>}
      {!active && <Notice kind="error">{t('errors.household_inactive', { householdRef: h.refCode ?? nameOf(head, lang) })}</Notice>}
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
            <button type="button" className="primary" disabled={issue.isPending} onClick={() => issue.mutate(h.documents)}>{t(issue.isPending ? 'idCard.issuing' : 'idCard.confirm')}</button>
            <button type="button" disabled={issue.isPending} onClick={() => setConfirming(false)}>{t('idCard.cancel')}</button>
          </div>
        </div>
      )}
      {cards.length > 0 && (
        <div className="idc-sheet">
          <p className="pr-note-small noprint">{t('idCard.printHint')}</p>
          {cards.map((c) => (
            <div className="idc-wrap" key={c.key}>
              <div className="idc-side"><span className="idc-label">{t('idCard.front')}{cards.length > 1 ? <> · <bdi>{c.card.nameEn || c.card.nameAr}</bdi></> : null}</span><CardFront card={c.card} /></div>
              <div className="idc-side"><span className="idc-label">{t('idCard.backLabel')}{cards.length > 1 ? <> · <bdi>{c.card.nameEn || c.card.nameAr}</bdi></> : null}</span><CardBack helpline={helpline} /></div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
