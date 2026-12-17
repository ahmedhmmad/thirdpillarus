export const INVITATION_STATUSES = ['sent', 'delivered', 'failed', 'opened', 'started', 'submitted', 'expired', 'cancelled'] as const;
/** invitation_full: agreed to all messages; invitation_only: asked for an invitation only (design 5.4). */
export const INVITATION_CONSENT_SOURCES = ['invitation_full', 'invitation_only'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];
export type InvitationConsentSource = (typeof INVITATION_CONSENT_SOURCES)[number];
