import { useTranslation } from 'react-i18next';
import { EmptyState } from '../ui/EmptyState';
import { Notice } from '../ui/Field';
import { PageHeader } from '../ui/PageHeader';

/**
 * What a country-scoped screen shows when the workspace gives it no country (screenCountry is 'pick' or 'forbidden'):
 * under "All countries", ask the user to pick one; otherwise the screen's not-allowed message, as an error notice
 * (the same look as RequirePermission). It makes no screen call and sends no x-country-id.
 */
export function WorkspaceNotice({ kind, forbidden }: { kind: 'pick' | 'forbidden'; forbidden?: string }) {
  const { t } = useTranslation();
  return kind === 'pick' ? <EmptyState>{t('shell.pickCountry')}</EmptyState> : <Notice kind="error">{forbidden ?? t('common.forbidden')}</Notice>;
}

/** The whole page for that case: the screen's own page class and header, then the notice. */
export function WorkspaceGate({ className, eyebrow, title, kind, forbidden }: {
  className: string; eyebrow?: string; title: string; kind: 'pick' | 'forbidden'; forbidden?: string;
}) {
  return (
    <section className={className}>
      <PageHeader eyebrow={eyebrow} title={title} />
      <WorkspaceNotice kind={kind} forbidden={forbidden} />
    </section>
  );
}
