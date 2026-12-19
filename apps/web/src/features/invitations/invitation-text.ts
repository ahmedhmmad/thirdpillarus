import type { TFunction } from 'i18next';
import { TOTAL_STEPS, type InvitationRow } from './invitations-api';

/** Why a message to the family did not go: the suppress reason, else the delivery status. */
function failureReason(r: InvitationRow, t: TFunction): string {
  const m = r.message;
  const key = m?.suppressReason ?? (m && ['failed', 'undelivered', 'awaiting_investigation'].includes(m.status) ? m.status : 'unknown');
  return t(`invitations.reason.${key}`, { defaultValue: t('invitations.reason.unknown') });
}

/** The line under the status chip (Invitations.dc.html): what the family did, or why nothing happened. */
export function detailText(r: InvitationRow, t: TFunction): string {
  switch (r.status) {
    case 'queued': return r.message?.holdReason === 'paused' ? t('invitations.detail.held') : t('invitations.detail.queued');
    case 'sent': return t('invitations.detail.sent');
    case 'delivered': return t('invitations.detail.delivered');
    case 'failed': return t('invitations.detail.failed', { reason: failureReason(r, t) });
    case 'opened': return t('invitations.detail.opened', { count: Math.max(1, r.openedCount) });
    case 'started': return r.lastStep === null ? t('invitations.detail.startedNoStep') : t('invitations.detail.started', { step: r.lastStep + 1, total: TOTAL_STEPS });
    case 'submitted': return r.householdRef ? t('invitations.detail.submitted', { ref: r.householdRef }) : t('invitations.detail.submittedNoRef');
    case 'expired': return t('invitations.detail.expired');
    case 'cancelled': return r.replaced ? t('invitations.detail.replaced') : t('invitations.detail.cancelled', { reason: r.cancelReason ?? '' });
  }
}

/** "WhatsApp", "WhatsApp + email": the channels the invitation's consent covers. */
export function channelText(r: InvitationRow, t: TFunction): string {
  const names = r.channels.map((c) => t(`invitations.channel.${c}`, { defaultValue: c }));
  return names.length ? names.join(' + ') : '—';
}

/** "Send new link" when the old one no longer works or never arrived; "Resend" otherwise (as the prototype words it). */
export const resendKey = (r: InvitationRow): 'invitations.sendNew' | 'invitations.resend' => (r.status === 'expired' || r.status === 'failed' ? 'invitations.sendNew' : 'invitations.resend');

/** Expired and cancelled rows have nothing to copy; a submitted one has no actions but "View application". */
export const canCopy = (r: InvitationRow): boolean => ['queued', 'sent', 'delivered', 'failed', 'opened', 'started'].includes(r.status);
