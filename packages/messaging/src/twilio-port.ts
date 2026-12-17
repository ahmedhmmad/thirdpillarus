/** The Twilio calls Phase 4b makes. Task 3 defines the credential checks; Task 4 adds senders, templates, sending and lookup. */
export type TwilioEndpoint = 'account' | 'messages' | 'content' | 'incoming_phone_numbers' | 'messaging_services';

/** One entry per call made with an API key. `ok` means Twilio answered 2xx. */
export type PermissionReport = Array<{ endpoint: TwilioEndpoint; ok: boolean; status: number }>;

export interface TwilioPort {
  /** Calls every endpoint 4b relies on with the API key (one page each); one that answers 401/403 shows as not ok. */
  checkApiKey(c: { accountSid: string; apiKeySid: string; apiKeySecret: string }): Promise<PermissionReport>;
  /** The Auth Token is proven by an authenticated account fetch (Account SID + Auth Token), separately from the API key. */
  checkAuthToken(c: { accountSid: string; authToken: string }): Promise<{ ok: boolean; status: number }>;
  /** Signs a sample request with the token and checks it with the same validator the webhook uses. */
  signatureSelfTest(authToken: string): boolean;
}
