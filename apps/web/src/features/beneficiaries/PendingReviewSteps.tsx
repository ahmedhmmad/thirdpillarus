import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

/** A family under review: what happens next and who does it, so nobody looks for a way to activate it here. */
export function PendingReviewSteps({ countryId, canApprove }: { countryId: string; canApprove: boolean }) {
  const { t } = useTranslation();
  return (
    <section className="card" aria-label={t('beneficiaries.statuses.pending_review')}>
      <p className="hh-waiting">{t('review.pendingFamily.title')}</p>
      <ol className="hh-steps">
        <li>{t('review.pendingFamily.fit')}</li>
        <li>{t('review.pendingFamily.decide')}</li>
        <li>{t('review.pendingFamily.after')}</li>
      </ol>
      {canApprove && <div className="hh-actions"><Link className="hh-log-link" to={`/review?kind=application&country=${countryId}`}>{t('review.pendingFamily.open')}</Link></div>}
    </section>
  );
}
