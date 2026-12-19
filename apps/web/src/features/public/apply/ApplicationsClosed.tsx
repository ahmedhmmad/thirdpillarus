import { t } from './strings';
import type { Bilingual, Lang } from './types';

/** A notice page: applications paused, an expired draft, or a link that is not one. */
export function ApplicationsClosed({ lang, kind, message, helpline, onRestart }: { lang: Lang; kind: 'closed' | 'expired' | 'invalid' | 'replaced' | 'inviteExpired' | 'inviteSubmitted'; message?: Bilingual | null; helpline?: string | null; onRestart?: () => void }) {
  const title = { closed: t(lang, 'closedTitle'), expired: t(lang, 'expiredTitle'), invalid: t(lang, 'invalidTitle'), replaced: t(lang, 'replacedTitle'), inviteExpired: t(lang, 'inviteExpiredTitle'), inviteSubmitted: t(lang, 'inviteSubmittedTitle') }[kind];
  const body = { closed: message?.[lang] ?? '', expired: t(lang, 'expiredBody'), invalid: t(lang, 'invalidBody'), replaced: t(lang, 'replacedBody'), inviteExpired: t(lang, 'inviteExpiredBody'), inviteSubmitted: t(lang, 'inviteSubmittedBody') }[kind];
  return (
    <section className="apl-card apl-notice" role="status" data-testid={`notice-${kind}`}>
      <h2 className="apl-h2">{title}</h2>
      {body ? <p>{body}</p> : null}
      {helpline && kind !== 'expired' ? <p data-testid="notice-helpline">{t(lang, 'helpline', { number: '\u2066' + helpline + '\u2069' })}</p> : null}
      {kind === 'expired' && onRestart ? <button type="button" className="apl-primary" onClick={onRestart}>{t(lang, 'startAgain')}</button> : null}
    </section>
  );
}
