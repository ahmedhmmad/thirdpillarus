import { SESv2Client, SendEmailCommand, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import type { EmailSender, OutgoingEmail } from './email-ports';

export interface Senders {
  /** Staff mail, and family mail while no family address is set. */
  from: string;
  /** The address families see and answer to, e.g. the shared office inbox. */
  familyFrom?: string;
}

/** Our message as the SES call takes it. A family email names the charity and is answered to the address it came from. */
export function sesInput(msg: OutgoingEmail, s: Senders): SendEmailCommandInput {
  const address = (msg.family && s.familyFrom) || s.from;
  return {
    FromEmailAddress: msg.family && !address.includes('<') ? `Third Pillar Charity <${address}>` : address,
    ...(msg.family && s.familyFrom ? { ReplyToAddresses: [s.familyFrom] } : {}),
    Destination: { ToAddresses: [msg.to] },
    Content: {
      Simple: {
        Subject: { Data: msg.subject, Charset: 'UTF-8' },
        Body: { Html: { Data: msg.html, Charset: 'UTF-8' }, Text: { Data: msg.text, Charset: 'UTF-8' } },
        ...(msg.unsubscribe ? { Headers: [{ Name: 'List-Unsubscribe', Value: `<${msg.unsubscribe}>` }, { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' }] } : {}),
        ...(msg.inline?.length ? {
          // BASE64: without it SES takes the file for 7-bit text, which a PNG is not
          Attachments: msg.inline.map((a) => ({ RawContent: a.data, ContentTransferEncoding: 'BASE64' as const, ContentDisposition: 'INLINE' as const, ContentId: a.cid, FileName: a.fileName, ContentType: a.contentType })),
        } : {}),
      },
    },
  };
}

/** Thin SES v2 adapter. */
export class SesEmailSender implements EmailSender {
  private readonly client: SESv2Client;
  constructor(private readonly senders: Senders, region?: string) {
    this.client = new SESv2Client(region ? { region } : {});
  }
  async send(msg: OutgoingEmail): Promise<{ messageId: string }> {
    const out = await this.client.send(new SendEmailCommand(sesInput(msg, this.senders)));
    if (!out.MessageId) throw new Error('SES returned no MessageId');
    return { messageId: out.MessageId };
  }
}
