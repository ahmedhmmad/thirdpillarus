import { t } from './strings';
import type { Lang } from './types';

export function Submitted({ lang, reference }: { lang: Lang; reference: string }) {
  return (
    <section className="apl-card apl-done" aria-labelledby="apl-done-h" data-testid="submitted">
      <h2 id="apl-done-h" className="apl-h2">{t(lang, 'doneTitle')}</h2>
      <p>{t(lang, 'doneBody')}</p>
      <p className="apl-refbox"><span>{t(lang, 'reference')}</span><strong dir="ltr" data-testid="reference">{reference}</strong></p>
      <p className="apl-note">{t(lang, 'doneNext')}</p>
    </section>
  );
}
