/** Creates the login identity (Cognito user) for an invited person. */
export interface IdentityProvider {
  /** Must not send any email itself: the invite mail comes from InviteMailer. `sub` is returned when known. */
  createUser(email: string): Promise<{ sub?: string }>;
}
export const IDENTITY_PROVIDER = Symbol('BMS_IDENTITY_PROVIDER');

/** Sends the invitation email. Real implementation: OutboxInviteMailer (notify module). */
export interface InviteMailer {
  sendInvite(invite: { userId: string; email: string; locale: 'ar' | 'en' }): Promise<void>;
}
export const INVITE_MAILER = Symbol('BMS_INVITE_MAILER');
