import { useMemo, useState, type ReactNode } from 'react';
import { countryLook, type FlagKind } from './country-look';
import { qrMatrix, qrPath, QUIET_ZONE } from './qr';
import { saveCardPng } from './save-png';
import { FAMILY_ID, formatDay, formatFullDate, SCAN, text, TITLE } from './strings';
import type { Lang, PublicCard, PublicDistribution } from './types';

/** The QR is drawn at a whole number of pixels per module, never smaller than this (design 5.8: at least 184 px). */
const MIN_QR_PX = 184;

function Flag({ kind }: { kind: FlagKind }) {
  if (kind === 'palestine') {
    return (
      <svg className="pid-flag" role="img" aria-label="Flag of Palestine" width="24" height="16" viewBox="0 0 6 4">
        <rect width="6" height="4" fill="#FFFFFF" /><rect width="6" height="1.333" fill="#000000" /><rect y="2.667" width="6" height="1.333" fill="#007A3D" /><path d="M0 0 L2 2 L0 4 Z" fill="#CE1126" />
      </svg>
    );
  }
  if (kind === 'egypt') {
    return (
      <svg className="pid-flag" role="img" aria-label="Flag of Egypt" width="24" height="16" viewBox="0 0 30 20">
        <rect width="30" height="20" fill="#FFFFFF" /><rect width="30" height="6.67" fill="#CE1126" /><rect y="13.33" width="30" height="6.67" fill="#000000" /><circle cx="15" cy="10" r="2" fill="#C09300" />
      </svg>
    );
  }
  return null;
}

/** The portrait tile when there is no photo (DigitalIDEgypt.dc.html). */
function Silhouette() {
  return (
    <svg viewBox="0 0 92 112" width="76" height="92" aria-hidden="true">
      <path d="M14 112 C16 78 30 68 46 68 C62 68 76 78 78 112 Z" fill="#5B4A6B" /><path d="M22 52 C20 22 72 22 70 52 C70 70 60 80 46 80 C32 80 22 70 22 52 Z" fill="#3E3350" />
      <ellipse cx="46" cy="50" rx="17" ry="20" fill="#C99A72" /><circle cx="40" cy="48" r="1.8" fill="#2B1D14" /><circle cx="52" cy="48" r="1.8" fill="#2B1D14" /><path d="M40 59 Q46 63 52 59" stroke="#7A4A35" strokeWidth="2" fill="none" strokeLinecap="round" />
    </svg>
  );
}

function Qr({ token, alt }: { token: string; alt: string }) {
  const { path, total, px } = useMemo(() => {
    const q = qrMatrix(token);
    const t = q.size + 2 * QUIET_ZONE;
    return { path: qrPath(q), total: t, px: Math.ceil(MIN_QR_PX / t) * t };
  }, [token]);
  return (
    <svg className="pid-qr" role="img" aria-label={alt} width={px} height={px} viewBox={`0 0 ${total} ${total}`} shapeRendering="crispEdges">
      <rect width={total} height={total} fill="#FFFFFF" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

const Ltr = ({ children }: { children: ReactNode }) => <bdi dir="ltr">{children}</bdi>;

function when(d: PublicDistribution, lang: Lang): ReactNode {
  if (!d.date) return null;
  return <>{formatDay(d.date, lang)}{d.start ? <> · <Ltr>{d.start}{d.end ? `–${d.end}` : ''}</Ltr></> : null}</>;
}

function NextBox({ list, lang, label, flag }: { list: PublicDistribution[]; lang: Lang; label: string; flag: FlagKind }) {
  const [first, ...rest] = list;
  if (!first) return null;
  return (
    <section className="pid-next" aria-labelledby="pid-next-h" data-testid="next-distribution">
      <span className="pid-next-head">
        <span className="pid-eyebrow" id="pid-next-h">{text(lang, 'next')}</span>
        <span className="pid-country"><Flag kind={flag} />{label}</span>
      </span>
      <span className="pid-next-name">{first.name}</span>
      {first.date ? (
        <span className="pid-next-line pid-next-when">
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /></svg>
          <span>{when(first, lang)}</span>
        </span>
      ) : null}
      {first.location ? (
        <span className="pid-next-line pid-next-where">
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></svg>
          <span className="pid-where"><span>{first.location.name}</span><span>{first.location.address}</span></span>
        </span>
      ) : null}
      {rest.length > 0 ? (
        <div className="pid-later">
          <span className="pid-later-h">{text(lang, 'later')}</span>
          <ul>{rest.map((d, i) => <li key={i}><span className="pid-later-name">{d.name}</span>{d.date ? <span className="pid-later-when">{when(d, lang)}</span> : null}</li>)}</ul>
        </div>
      ) : null}
    </section>
  );
}

const pick = (lang: Lang, ar: string | undefined, en: string | undefined): string => (lang === 'ar' ? ar || en : en || ar) ?? '';

/**
 * The digital family ID (DigitalID.dc.html; the Egypt variant, DigitalIDEgypt.dc.html, differs only in the flag and country line,
 * which come from the card's country). The country decides which parts exist (the server leaves out what it hides), so a missing
 * part is simply not drawn.
 */
export function DigitalFamilyIdCard({ card, lang, onSwitchLang, photoSrc }: { card: PublicCard; lang: Lang; onSwitchLang: () => void; photoSrc?: string }) {
  const look = countryLook(card.household.country);
  const { holder } = card;
  const nameEn = holder.nameEn ?? '';
  const nameAr = holder.nameAr ?? '';
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async () => {
    setSaving(true);
    setFailed(false);
    try { await saveCardPng(card); } catch { setFailed(true); } finally { setSaving(false); }
  };
  const rows: Array<[string, ReactNode]> = [];
  if (card.programs && card.programs.length > 0) rows.push([text(lang, 'programs'), card.programs.map((p) => pick(lang, p.nameAr, p.nameEn)).join(lang === 'ar' ? '، ' : ', ')]);
  if (card.members && card.members.length > 0) rows.push([text(lang, 'covers'), card.members.map((m) => pick(lang, m.nameAr, m.nameEn)).join(lang === 'ar' ? '، ' : ', ')]);
  if (card.beneficiarySince) rows.push([text(lang, 'since'), formatFullDate(card.beneficiarySince, lang)]);

  return (
    <div className="pid" data-testid="digital-id">
      <header className="pid-head">
        <h1 className="pid-title">
          <span className="pid-title-en" lang="en" dir="ltr">{TITLE.en}</span>
          <span className="pid-title-ar" lang="ar" dir="rtl">{TITLE.ar}</span>
        </h1>
        <button type="button" className="pid-lang" onClick={onSwitchLang} aria-label={text(lang, 'switchLabel')} lang={lang === 'en' ? 'ar' : 'en'}>{text(lang, 'switchTo')}</button>
      </header>

      <section className="pid-card" aria-label={TITLE[lang]}>
        <div className="pid-card-top">
          <img className="pid-logo" src="/brand/card-logo-navy.png" alt="Third Pillar" width="140" height="34" />
          <div className="pid-idbox">
            <span className="pid-eyebrow pid-idlabel">{FAMILY_ID.en}</span>
            <span className="pid-idlabel-ar" lang="ar" dir="rtl">{FAMILY_ID.ar}</span>
            <span className="pid-ref" dir="ltr" data-testid="family-ref">{card.household.refCode ?? ''}</span>
          </div>
        </div>
        <div className="pid-person">
          <span className="pid-photo">
            {photoSrc ? <img src={photoSrc} alt={text(lang, 'photoAlt')} referrerPolicy="no-referrer" /> : <Silhouette />}
          </span>
          <div className="pid-names">
            {nameEn ? <span className="pid-name-en" lang="en" dir="ltr">{nameEn}</span> : null}
            {nameAr ? <span className={nameEn ? 'pid-name-ar' : 'pid-name-en'} lang="ar" dir="rtl">{nameAr}</span> : null}
            <span className="pid-meta">{look.line[lang]} · {text(lang, 'householdOf', { n: card.household.size })}</span>
            {holder.role === 'spouse' ? <span className="pid-meta">{text(lang, 'spouse')}</span> : null}
          </div>
        </div>
        <div className="pid-qrpanel">
          <Qr token={card.qrToken} alt={text(lang, 'qrAlt')} />
          <span className="pid-scan-en" lang="en" dir="ltr">{SCAN.en}</span>
          <span className="pid-scan-ar" lang="ar" dir="rtl">{SCAN.ar}</span>
        </div>
      </section>

      <NextBox list={card.nextDistributions} lang={lang} label={look.label[lang]} flag={look.flag} />

      {rows.length > 0 ? (
        <section className="pid-details">
          {rows.map(([k, v]) => <div className="pid-row" key={k}><span className="pid-row-k">{k}</span><span className="pid-row-v">{v}</span></div>)}
        </section>
      ) : null}

      <button type="button" className="pid-save" onClick={() => void save()} disabled={saving}>{text(lang, saving ? 'saving' : 'save')}</button>
      {failed ? <p className="pid-note pid-error" role="alert">{text(lang, 'saveFailed')}</p> : null}
      <p className="pid-note">{text(lang, 'homeScreen')}</p>
    </div>
  );
}
