/** The Twilio calls Phase 4b makes: credential checks, sender and template sync, sending, and message lookup. */
export type TwilioEndpoint = 'account' | 'messages' | 'content' | 'incoming_phone_numbers' | 'messaging_services' | 'whatsapp_senders';

/** One entry per call made with an API key. `ok` means Twilio answered 2xx. */
export type PermissionReport = Array<{ endpoint: TwilioEndpoint; ok: boolean; status: number }>;

/** The API key Twilio calls are made with. */
export interface TwilioCreds { accountSid: string; apiKeySid: string; apiKeySecret: string }

export type SenderKind = 'whatsapp' | 'sms_number' | 'sms_alpha' | 'messaging_service';
export interface SenderRecord { sid: string; kind: SenderKind; address: string | null }

export type TemplateWhatsappState = 'approved' | 'pending' | 'rejected' | 'paused' | 'disabled' | 'missing' | 'not_submitted';
export interface TemplateRecord {
  contentSid: string;
  name: string;
  language: string;
  variables: string[];
  body: string | null;
  whatsappState: TemplateWhatsappState;
}

/**
 * A status that says Twilio did not judge the credential: too many requests (429), request timeout (408) or a server
 * error. It must never read as "the credential is invalid".
 */
export const isTwilioUnreachableStatus = (status: number): boolean => status === 408 || status === 429 || status >= 500;

/** One message to send: a template with its variables, or a free text. */
export type SendMessage = { from: string; to: string; statusCallback: string; channel: 'whatsapp' | 'sms' }
  & ({ contentSid: string; variables: Record<string, string>; body?: undefined } | { body: string; contentSid?: undefined; variables?: undefined });

export interface TwilioPort {
  /** Calls every endpoint 4b relies on with the API key (one page each); one that answers 401/403 shows as not ok. */
  checkApiKey(c: TwilioCreds): Promise<PermissionReport>;
  /** The Auth Token is proven by an authenticated account fetch (Account SID + Auth Token), separately from the API key. */
  checkAuthToken(c: { accountSid: string; authToken: string }): Promise<{ ok: boolean; status: number }>;
  /** Signs a sample request with the token and checks it with the same validator the webhook uses. */
  signatureSelfTest(authToken: string): boolean;
  /** WhatsApp senders, phone numbers, messaging services and alphanumeric sender IDs. Throws when Twilio refuses or cannot be reached. */
  listSenders(c: TwilioCreds): Promise<SenderRecord[]>;
  /** Content templates with their WhatsApp approval state. Throws when Twilio refuses or cannot be reached. */
  listTemplates(c: TwilioCreds): Promise<TemplateRecord[]>;
  /** A template (ContentSid and its variables) or, inside WhatsApp's 24-hour window, a staff free-text reply (`body`). */
  send(c: TwilioCreds, m: SendMessage): Promise<{ sid: string; status: string }>;
  fetchMessage(c: TwilioCreds, sid: string): Promise<{ sid: string; status: string; price: string | null; priceUnit: string | null; errorCode: number | null }>;
  /** `to` and `from` are addresses as the message was sent (no `whatsapp:` prefix); `channel` tells the client to add it. */
  listMessages(c: TwilioCreds, q: { to: string; from: string; after: Date; before: Date; channel?: 'whatsapp' | 'sms' }): Promise<Array<{ sid: string; status: string; dateCreated: Date; contentSid?: string; body?: string }>>;
  /** The bytes of one attachment of a family's reply (`MediaUrl<n>` of the webhook). Only an https://api.twilio.com URL is fetched. */
  fetchMedia(c: TwilioCreds, url: string, maxBytes: number): Promise<MediaFetch>;
  /** Deletes the attachment from Twilio once it is kept (or refused). Already gone (404) is done. */
  deleteMedia(c: TwilioCreds, url: string): Promise<void>;
  /** Deletes the record of one message, sent or received, with its text and attachments. Unknown to Twilio (404) is done. */
  deleteMessage(c: TwilioCreds, sid: string): Promise<void>;
}

/** An attachment, or `tooLarge` when it passed `maxBytes` (stopped there, never read whole). */
export type MediaFetch = { body: Buffer; contentType: string | null } | { tooLarge: true };

/** What an admin does when Twilio refuses one endpoint for the API key (English; the page shows the endpoint code in the user's language). */
export const ENDPOINT_HINTS: Record<TwilioEndpoint, string> = {
  account: 'This API key cannot read the Twilio account. Check the Account SID and the API Key SID.',
  messages: 'This API key cannot read or send messages. Give it Messaging access in Twilio.',
  content: 'This API key cannot read message templates. Give it Content read access in Twilio.',
  incoming_phone_numbers: 'This API key cannot read phone numbers. Give it Phone Numbers read access in Twilio.',
  messaging_services: 'This API key cannot read messaging services. Give it Messaging Services read access in Twilio.',
  whatsapp_senders: 'This API key cannot read WhatsApp senders. Give it Messaging read access in Twilio.',
};
