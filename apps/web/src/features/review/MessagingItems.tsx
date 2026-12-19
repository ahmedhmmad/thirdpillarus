import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';

type Kind = 'template_not_approved' | 'sender_missing' | 'awaiting_investigation' | 'consent_exception' | 'budget_warning';
type Action = 'open_messaging_settings' | 'open_messages' | 'open_consent_followup' | 'open_country_settings';
export interface MessagingReviewItem { kind: Kind; key: string; action: Action; actionAllowed: boolean; params: Record<string, string | number | boolean | null> }
interface Result { items: MessagingReviewItem[]; moreMessages: boolean }

const KINDS: readonly Kind[] = ['template_not_approved', 'sender_missing', 'awaiting_investigation', 'consent_exception', 'budget_warning'];
const TONE = { template_not_approved: 'warn', sender_missing: 'danger', awaiting_investigation: 'warn', consent_exception: 'info', budget_warning: 'warn' } as const;
/** Where each action leads (the staff web routes). */
export const ACTION_ROUTE: Record<Action, string> = {
  open_messaging_settings: '/settings/messaging',
  open_messages: '/messages?tab=attention',
  open_consent_followup: '/consent-exceptions',
  open_country_settings: '/countries',
};

/**
 * The Messaging tab of Needs review: what stops messages going out or needs a person to look, built from the current state (so an item
 * leaves by itself when its cause is fixed). Each item says what is wrong and has one action; when the user cannot take it, the item says who can.
 */
export function MessagingItems({ countryId, perms }: { countryId: string; perms: readonly string[] }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ['review-messaging', countryId],
    queryFn: () => api<Result>('/api/review/messaging', { headers: { 'x-country-id': countryId } }),
    retry: false,
  });
  void perms;
  const items = q.data?.items ?? [];
  return (
    <>
      <p className="rv-intro">{t('review.messaging.intro')}</p>
      {q.isError && <Notice kind="error">{apiErrorText(q.error, t)}</Notice>}
      {q.isPending && !q.isError && <p>{t('common.loading')}</p>}
      {q.data && items.length === 0 && <EmptyState>{t('review.messaging.empty')}</EmptyState>}
      {KINDS.map((k) => {
        const group = items.filter((i) => i.kind === k);
        if (group.length === 0) return null;
        return (
          <section key={k} className="rv-money" aria-labelledby={`rv-msg-${k}`} data-testid={`messaging-${k}`}>
            <h2 id={`rv-msg-${k}`} className="rv-section">{t(`review.messaging.sections.${k}`)}</h2>
            {group.map((i) => <ItemCard key={`${i.kind}-${i.key}`} item={i} />)}
          </section>
        );
      })}
      {q.data?.moreMessages && <Notice kind="ok">{t('review.messaging.moreMessages')}</Notice>}
    </>
  );
}

function label(t: (k: string, o?: Record<string, unknown>) => string, group: string, value: unknown): string {
  return typeof value === 'string' && value ? t(`${group}.${value}`, { defaultValue: value }) : '';
}

function ItemCard({ item: i }: { item: MessagingReviewItem }) {
  const { t } = useTranslation();
  const p = i.params;
  const vars = {
    purpose: label(t, 'messages.purpose', p.purpose), language: p.language === 'ar' ? t('messages.language.ar') : t('messages.language.en'),
    state: label(t, 'review.messaging.states', p.state), channel: label(t, 'messages.channel', p.channel), recipient: label(t, 'review.messaging.recipients', p.recipient),
    reason: label(t, 'review.messaging.reasons', p.reason), exceptionKind: label(t, 'consentFollowUp.kinds', p.exceptionKind), count: p.count ?? 0,
    used: p.usedUsd ?? 0, budget: p.budgetUsd ?? 0, percent: p.percent ?? 0, sender: p.sender ?? '',
  };
  const text = i.kind === 'budget_warning' && p.exhausted ? t('review.messaging.text.budget_exhausted', vars) : t(`review.messaging.text.${i.kind}`, vars);
  return (
    <article className="card rv-item" data-testid="messaging-review-item" data-kind={i.kind}>
      <div className="rv-row">
        <div className="rv-main">
          <div className="rv-title">
            <Badge tone={TONE[i.kind]} compact>{t(`review.messaging.kinds.${i.kind}`)}</Badge>
            <h3 className="rv-name" dir="auto">{text}</h3>
          </div>
        </div>
        <div className="rv-actions">
          {i.actionAllowed
            ? <Link className="primary compact rv-open" to={ACTION_ROUTE[i.action]}>{t(`review.messaging.actions.${i.action}`)}</Link>
            : <span className="rv-meta">{t(`review.messaging.askAdmin.${i.action}`)}</span>}
        </div>
      </div>
    </article>
  );
}
