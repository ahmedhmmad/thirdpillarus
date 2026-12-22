import { useTranslation } from 'react-i18next';
import { Badge } from '../../ui/Badge';
import type { MemberTag } from './types';

/** A person's tags (automatic; staff never add one by hand). Tags only: the medical answers behind them are never shown here. */
export function TagChips({ tags }: { tags: MemberTag[] | undefined }) {
  const { t, i18n } = useTranslation();
  if (!tags || tags.length === 0) return <span className="hh-muted">{t('beneficiaries.tags.none')}</span>;
  return <span className="hh-tags">{tags.map((x) => <Badge key={x.key} tone="tag" compact>{i18n.language === 'ar' ? x.nameAr : x.nameEn}</Badge>)}</span>;
}

/** Shown only for an enrolment that began after the family's first tag history row (the API decides), so older families never show a false change. */
export function TagsChangedNote({ changed }: { changed: boolean | undefined }) {
  const { t } = useTranslation();
  if (!changed) return null;
  return (
    <p className="notice hh-tags-changed" role="status">
      <strong>{t('beneficiaries.tags.changed')}</strong> {t('beneficiaries.tags.changedNote')}
    </p>
  );
}
