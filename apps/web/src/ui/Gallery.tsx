import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber, type Lang } from '../i18n/format';
import { Badge, householdTone, zakatTone, type Tone } from './Badge';
import { EmptyState } from './EmptyState';
import { Field, Notice } from './Field';
import { IconDashboard, IconImport, IconIntake, IconLock, IconPeople, IconPrograms, IconReview } from './icons';
import { autoDir, Ltr } from './Ltr';
import { PageHeader } from './PageHeader';
import { TableWrap } from './TableWrap';

// Fixed sample data. The long name matches e2e/visual/fixtures.ts (LONG_AR_NAME): it catches clipping in every look.
const LONG_AR_NAME = 'فَاطِمَةُ الزَّهْرَاءِ بِنْتُ عَبْدِ الرَّحْمٰنِ أَبُو الْحَسَنِ الشُّوَيْكِيّ';
const ROWS = [
  { ref: 'TP-GZ-00418', name: LONG_AR_NAME, status: 'pending_review', zakat: 'needs_review', dependents: 6 },
  { ref: 'TP-GZ-00301', name: 'Amina Haddad', status: 'active', zakat: 'eligible', dependents: 3 },
  { ref: 'TP-EG-01120', name: 'سارة يوسف', status: 'denied', zakat: 'not_eligible_nisab', dependents: 12 },
] as const;
const STATUSES = ['active', 'pending_review', 'waiting_list', 'denied', 'draft', 'inactive'] as const;
const TONES: readonly Tone[] = ['info', 'solid', 'warn', 'danger', 'neutral', 'muted', 'success', 'tag'];

/** Every shared class and primitive on one page, in the current language. Registered at /__ui in e2e builds only. */
export function Gallery() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const [tab, setTab] = useState<'family' | 'notes' | 'documents'>('family');
  const [mode, setMode] = useState<'invite' | 'create'>('invite');
  const [pressed, setPressed] = useState<string>('active');

  return (
    <main className="page">
      <PageHeader
        eyebrow={t('nav.beneficiaries')}
        title={LONG_AR_NAME}
        titleDir="auto"
        actions={
          <>
            <button type="button">{t('common.cancel')}</button>
            <button type="button" className="primary">{t('common.save')}</button>
          </>
        }
      />

      <Field id="g-search" label={t('beneficiaries.search')}>
        {(id, a11y) => <input id={id} type="search" defaultValue={LONG_AR_NAME} {...autoDir} {...a11y} />}
      </Field>

      <div role="tablist" aria-label={t('beneficiaries.household')}>
        {(['family', 'notes', 'documents'] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} tabIndex={tab === k ? 0 : -1} onClick={() => setTab(k)}>
            {t(`beneficiaries.tabs.${k}`)}
          </button>
        ))}
      </div>

      <div className="split">
        <section className="card">
          <h2>{t('beneficiaries.title')}</h2>
          <TableWrap label={t('beneficiaries.title')}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t('beneficiaries.col.ref')}</th>
                  <th>{t('beneficiaries.col.head')}</th>
                  <th>{t('beneficiaries.col.status')}</th>
                  <th>{t('beneficiaries.col.zakat')}</th>
                  <th className="num">{t('beneficiaries.col.dependents')}</th>
                </tr>
              </thead>
              <tbody>
                {ROWS.map((r) => (
                  <tr key={r.ref}>
                    <td><Ltr>{r.ref}</Ltr></td>
                    <td><a href={`#${r.ref}`} {...autoDir}>{r.name}</a></td>
                    <td><Badge tone={householdTone(r.status)}>{t(`beneficiaries.statuses.${r.status}`)}</Badge></td>
                    <td><Badge tone={zakatTone(r.zakat)} compact>{t(`intake.zakat.outcome.${r.zakat}`)}</Badge></td>
                    <td className="num"><Ltr>{formatNumber(r.dependents, lang)}</Ltr></td>
                  </tr>
                ))}
                <tr>
                  <td><Ltr>TP-GZ-00419</Ltr></td>
                  <td colSpan={4}><Badge tone="tag">{LONG_AR_NAME}</Badge></td>
                </tr>
              </tbody>
            </table>
          </TableWrap>
          <EmptyState action={<a href="#intake">{t('nav.intake')}</a>}>{t('beneficiaries.empty')}</EmptyState>
        </section>

        <aside className="card emphasis">
          <h2>{t('beneficiaries.person.edit')}</h2>
          <Field id="g-name" label={t('beneficiaries.col.name')} required>
            {(id, a11y) => <input id={id} type="text" defaultValue="سارة يوسف" required {...autoDir} {...a11y} />}
          </Field>
          <Field id="g-email" label={t('users.email')}>
            {(id, a11y) => <input id={id} type="email" defaultValue="w@example.org" dir="ltr" {...a11y} />}
          </Field>
          <Field id="g-status" label={t('beneficiaries.status')}>
            {(id, a11y) => (
              <select id={id} defaultValue="active" {...a11y}>
                {STATUSES.map((s) => <option key={s} value={s}>{t(`beneficiaries.statuses.${s}`)}</option>)}
              </select>
            )}
          </Field>
          <Field id="g-reason" label={t('common.reason')} required error={t('common.reasonRequired')}>
            {(id, a11y) => <textarea id={id} rows={3} {...a11y} />}
          </Field>
          <label className="label">
            <input type="checkbox" defaultChecked /> {t('beneficiaries.person.deceased')}
          </label>
        </aside>
      </div>

      <section className="card">
        <h2>{t('common.save')}</h2>
        <div className="page-header-actions">
          <button type="button" className="primary">{t('common.save')}</button>
          <button type="button">{t('common.cancel')}</button>
          <button type="button" className="neutral">{t('common.loadMore')}</button>
          <button type="button" className="quiet">{t('beneficiaries.person.open')}</button>
          <button type="button" className="danger">{t('beneficiaries.wakalah.revoke')}</button>
          <button type="button" className="primary compact">{t('users.inviteButton')}</button>
          <button type="button" className="primary large">{t('users.createButton')}</button>
          <button type="button" className="primary" disabled>{t('common.save')}</button>
        </div>

        <div className="page-header-actions" role="group" aria-label={t('beneficiaries.status')}>
          {STATUSES.slice(0, 3).map((s) => (
            <button key={s} type="button" className="pill" aria-pressed={pressed === s} onClick={() => setPressed(s)}>
              {t(`beneficiaries.statuses.${s}`)}
            </button>
          ))}
        </div>
        <div className="segmented" role="group" aria-label={t('common.active')}>
          <button type="button" className="pill" aria-pressed="true">{t('common.yes')}</button>
          <button type="button" className="pill" aria-pressed="false">{t('common.no')}</button>
        </div>

        <div role="tablist" className="tabs-pills" aria-label={t('users.title')}>
          {(['invite', 'create'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={mode === k} tabIndex={mode === k ? 0 : -1} onClick={() => setMode(k)}>
              {t(k === 'invite' ? 'users.inviteTab' : 'users.createTab')}
            </button>
          ))}
        </div>
      </section>

      <div className="grid">
        <section className="card">
          <h2>{t('beneficiaries.status')}</h2>
          <div className="page-header-actions">
            {TONES.map((tone) => <Badge key={tone} tone={tone}>{tone}</Badge>)}
            <span className="badge count">3</span>
          </div>
          <ul className="chips">
            <li className="chip">{t('nav.programs')}</li>
            <li className="chip">{t('beneficiaries.sources.import')}</li>
          </ul>
        </section>

        <section className="card">
          <h2>{t('notifications.title')}</h2>
          <Notice kind="ok">{t('beneficiaries.saved')}</Notice>
          <Notice kind="error">{t('common.error')}</Notice>
          <p className="ok">{t('users.invited')}</p>
          <p className="error">{t('common.reasonRequired')}</p>
          <div className="popover">
            <strong>{t('notifications.title')}</strong>
            <p>{t('common.none')}</p>
          </div>
        </section>

        <section className="card">
          <h2>{t('nav.home')}</h2>
          <div className="tile">
            <span className="eyebrow">{t('beneficiaries.col.dependents')}</span>
            <strong><Ltr>{formatNumber(1234, lang)}</Ltr></strong>
            <div className="progress" style={{ '--pct': '40%' } as CSSProperties}><span /></div>
          </div>
          <p className="preview">{t('beneficiaries.noRef')}</p>
          <p className="page-header-actions">
            <IconDashboard /><IconPeople /><IconIntake /><IconPrograms /><IconLock /><IconReview /><IconImport />
          </p>
        </section>
      </div>
    </main>
  );
}
