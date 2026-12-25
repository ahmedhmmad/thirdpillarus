import { useTranslation } from 'react-i18next';

/** Under a free-text box of a money record: the record is never deleted, not even when the family's personal data is. */
export function NoNames() {
  const { t } = useTranslation();
  return <span className="no-names">{t('common.noNames')}</span>;
}
