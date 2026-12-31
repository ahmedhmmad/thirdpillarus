import type { Problem } from './model';
import { t } from './strings';
import type { Lang } from './types';

/** Exactly what is missing or wrong, each with its reason. Choosing one goes to its question. */
export function StillNeeded({ lang, problems, name, onOpen }: { lang: Lang; problems: readonly Problem[]; name: (field: string) => string; onOpen: (p: Problem) => void }) {
  if (problems.length === 0) return null;
  return (
    <section id="still-needed" className="apl-card apl-needed" role="alert" tabIndex={-1} data-testid="still-needed">
      <h2 className="apl-h2">{t(lang, 'stillNeeded', { n: problems.length })}</h2>
      <ul>
        {problems.map((p) => (
          <li key={p.field}>
            <button type="button" className="apl-link" onClick={() => onOpen(p)}>{name(p.field)}</button>
            {p.code === 'required' ? null : <span>{t(lang, p.code)}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
