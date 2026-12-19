import { t } from './strings';
import type { Bilingual, Lang } from './types';

/** A notice page: applications paused, an expired draft, or a link that is not one. */
export function ApplicationsClosed({ lang, kind, message, onRestart }: { lang: Lang; kind: 'closed' | 'expired' | 'invalid'; message?: Bilingual | null; onRestart?: () => void }) {
  const title = kind === 'closed' ? t(lang, 'closedTitle') : kind === 'expired' ? t(lang, 'expiredTitle') : t(lang, 'invalidTitle');
  const body = kind === 'closed' ? message?.[lang] ?? '' : kind === 'expired' ? t(lang, 'expiredBody') : t(lang, 'invalidBody');
  return (
    <section className="apl-card apl-notice" role="status" data-testid={`notice-${kind}`}>
      <h2 className="apl-h2">{title}</h2>
      {body ? <p>{body}</p> : null}
      {kind === 'expired' && onRestart ? <button type="button" className="apl-primary" onClick={onRestart}>{t(lang, 'startAgain')}</button> : null}
    </section>
  );
}
