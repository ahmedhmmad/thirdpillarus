import { useTranslation } from 'react-i18next';
import { fillWakalahText, WAKALAH_SCOPES, type WakalahText as Text } from '@bms/shared';

/** The authorization text in one language, as it is read aloud: the signer, who it covers, and the chosen scopes. */
export function WakalahText({ lang, text, name, guardian, scopes, project, testId }: {
  lang: 'ar' | 'en'; text: Text; name: string; guardian: boolean; scopes: readonly string[]; project: string; testId?: string;
}) {
  const { t } = useTranslation();
  const chosen = WAKALAH_SCOPES.filter((s) => scopes.includes(s));
  return (
    <div lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} {...(testId ? { 'data-testid': testId } : {})} className="tile zk-wording">
      <p>{fillWakalahText(guardian ? text.introGuardian : text.introSelf, { name })}</p>
      {chosen.length === 0 ? (
        <p>{t('zakat.wording.none', { lng: lang })}</p>
      ) : (
        <ul>{chosen.map((s) => <li key={s}>{fillWakalahText(text[s], { project: project.trim() || '…' })}</li>)}</ul>
      )}
      <p>{text.outro}</p>
    </div>
  );
}
